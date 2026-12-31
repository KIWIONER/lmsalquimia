import { create } from 'zustand';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';

export const DEFAULT_TEST_QUESTIONS = 3;

export type ChatMode = 'chat' | 'card_quiz' | 'card_summary' | 'card_highlight';

export interface ChatCitation {
  documento_id: string;
  titulo: string;
  unidad: string;
  pagina_inicio: number;
}

export interface ChatMessage {
  id?: string;
  role: 'user' | 'assistant' | 'system_info';
  content: string;
  isProactive?: boolean;
  status?: 'pending' | 'done' | 'error';
  citations?: ChatCitation[];
}

export interface ChatContext {
  mode?: ChatMode;
  displayLabel?: string;
  isTestRequest?: boolean;
  isHighlightRequest?: boolean;
  isTestContinuation?: boolean;
  isHidden?: boolean;
  targetBlockId?: string;
  blockContent?: string;
  sessionId?: string;
  current_slug?: string;
  [key: string]: unknown;
}

export interface ChatState {
  messages: ChatMessage[];
  loading: boolean;
  isTestActive: boolean;
  activeTestContent: string;
  activeTestSessionId: string | null;
  activeTestingCardId: string | null;
  testQuestionCount: number;
  completedCardIds: string[];
  summarizedCardIds: string[];
  cardHighlights: Record<string, string[]>;
  isOpen: boolean;

  openChat: () => void;
  closeChat: () => void;
  toggleChat: () => void;
  addMessage: (msg: ChatMessage) => void;
  setLoading: (val: boolean) => void;
  setTestActive: (val: boolean) => void;
  setActiveTestContent: (content: string) => void;
  setActiveTestingCardId: (id: string | null) => void;
  markCardCompleted: (cardId: string) => void;
  endTest: () => void;
  markCardSummarized: (cardId: string) => void;
  setCardHighlights: (cardId: string, phrases: string[]) => void;
  clearCardHighlights: (cardId: string) => void;
  initChatIfNeeded: (initialMessage: ChatMessage) => void;
  sendMessage: (text: string, context?: ChatContext) => Promise<void>;
}

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  loading: false,

  // ── Estado del Test ──
  isTestActive: false,
  activeTestContent: '',
  activeTestSessionId: null,
  activeTestingCardId: null,
  testQuestionCount: 0,
  completedCardIds: [],

  // ── Estado de Resúmenes ──
  summarizedCardIds: [],

  // ── Estado de Subrayados ──
  cardHighlights: {},

  // ── Chat UI ──
  isOpen: false,

  // ── Acciones básicas ──
  openChat: () => set({ isOpen: true }),
  closeChat: () => set({ isOpen: false }),
  toggleChat: () => set((state) => ({ isOpen: !state.isOpen })),
  addMessage: (msg) => set((state) => ({ messages: [...state.messages, msg] })),
  setLoading: (val) => set({ loading: val }),

  // ── Test ──
  setTestActive: (val) => set({ isTestActive: val }),
  setActiveTestContent: (content) => set({ activeTestContent: content }),
  setActiveTestingCardId: (id) => set({ activeTestingCardId: id }),
  markCardCompleted: (cardId) =>
    set((state) => ({
      completedCardIds: [...new Set([...state.completedCardIds, cardId])],
    })),
  endTest: () =>
    set((state) => {
      const cardToMark = state.activeTestingCardId;
      return {
        isTestActive: false,
        activeTestSessionId: null,
        activeTestingCardId: null,
        testQuestionCount: 0,
        completedCardIds: cardToMark
          ? [...new Set([...state.completedCardIds, cardToMark])]
          : state.completedCardIds,
      };
    }),

  // ── Resúmenes ──
  markCardSummarized: (cardId) =>
    set((state) => ({
      summarizedCardIds: [...new Set([...state.summarizedCardIds, cardId])],
    })),

  // ── Subrayados ──
  setCardHighlights: (cardId, phrases) =>
    set((state) => ({
      cardHighlights: { ...state.cardHighlights, [cardId]: phrases },
    })),
  clearCardHighlights: (cardId) =>
    set((state) => {
      const next = { ...state.cardHighlights };
      delete next[cardId];
      return { cardHighlights: next };
    }),

  // ── Chat ──
  initChatIfNeeded: (initialMessage) =>
    set((state) => {
      if (state.messages.length === 0) return { messages: [initialMessage] };
      return state;
    }),

  // ── sendMessage: Hub central de comunicación con /api/cerebro (Next.js API Route) ──
  sendMessage: async (text: string, context: ChatContext = {}) => {
    const { addMessage, setLoading, openChat, setCardHighlights, markCardSummarized, endTest } =
      get();

    // Evitar doble clic / envíos concurrentes que desalineen el contador de preguntas
    if (get().loading) return;

    const isTestRequest = context.isTestRequest === true;
    const isSummaryRequest = context.isTestRequest === false;
    const isHighlightRequest = context.isHighlightRequest === true;
    const isTestContinuation = context.isTestContinuation === true;
    const isOptionSelect = context.isOptionSelect === true;
    const totalQuestions = DEFAULT_TEST_QUESTIONS;
    const effectiveMode: ChatMode =
      isTestRequest || isOptionSelect || isTestContinuation
        ? 'card_quiz'
        : isHighlightRequest
          ? 'card_highlight'
          : isSummaryRequest
            ? 'card_summary'
            : (context.mode ?? 'chat');

    // ── Iniciar sesión nueva para un test fresco ──
    if (isTestRequest) {
      const testSessionId = `test-${context.targetBlockId || 'card'}-${Date.now()}`;
      set({
        isTestActive: true,
        activeTestSessionId: testSessionId,
        activeTestingCardId: context.targetBlockId || null,
        testQuestionCount: 1,
      });
      if (context.blockContent) get().setActiveTestContent(context.blockContent);
    }

    openChat();

    // ── Indicador visual en el chat ──
    let pendingInfoId: string | null = null;
    if (context.isHidden) {
      if (!isOptionSelect) {
        let infoText = 'Procesando...';
        if (isTestRequest) infoText = 'Generando test de autoevaluación...';
        else if (isSummaryRequest) infoText = 'Generando resumen de la tarjeta...';
        else if (isHighlightRequest) infoText = 'Analizando contenido para subrayar...';
        else if (isTestContinuation) infoText = 'Generando siguiente pregunta...';
        pendingInfoId = `sys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        addMessage({ id: pendingInfoId, role: 'system_info', content: infoText, status: 'pending' });
      }
    } else {
      const visibleText =
        context.displayLabel?.trim() ||
        (effectiveMode === 'card_quiz'
          ? 'Mini-test de la tarjeta'
          : effectiveMode === 'card_summary'
            ? 'Resumen de la tarjeta'
            : effectiveMode === 'card_highlight'
              ? 'Subrayado clave de la tarjeta'
              : text);
      addMessage({ role: 'user', content: visibleText });
    }

    const resolvePendingInfo = (status: 'done' | 'error', finalContent?: string) => {
      if (!pendingInfoId) return;
      const targetId = pendingInfoId;
      set((state) => ({
        messages: state.messages.map((m) =>
          m.id === targetId
            ? { ...m, status, ...(finalContent ? { content: finalContent } : {}) }
            : m
        ),
      }));
    };

    setLoading(true);

    const freshStateUpdated = get();
    const isAdvancingTest = freshStateUpdated.isTestActive && (isOptionSelect || isTestContinuation);
    const currentQuestionNum = isAdvancingTest
      ? freshStateUpdated.testQuestionCount + 1
      : freshStateUpdated.testQuestionCount;

    let sessionId =
      context.sessionId ||
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `anon-${crypto.randomUUID()}`
        : `anon-${Date.now()}`);

    const cardId = (context.targetBlockId || freshStateUpdated.activeTestingCardId || '').trim() || undefined;
    const rawCardText =
      effectiveMode === 'card_quiz' && (isOptionSelect || isTestContinuation)
        ? freshStateUpdated.activeTestContent || context.blockContent || ''
        : context.blockContent || '';
    const cardText = effectiveMode !== 'chat' && rawCardText ? rawCardText.slice(0, 12000) : undefined;

    let aiInput: string;
    if (isTestRequest) {
      sessionId = freshStateUpdated.activeTestSessionId || `test-${Date.now()}`;
      aiInput = `Genera la pregunta 1 de ${totalQuestions} del mini-test de esta tarjeta.`;
    } else if (isOptionSelect || isTestContinuation) {
      sessionId = freshStateUpdated.activeTestSessionId || `test-resume-${Date.now()}`;
      const isFinalEvaluation = currentQuestionNum > totalQuestions;
      const lastAssistantMsg = [...freshStateUpdated.messages].reverse().find((m) => m.role === 'assistant');
      const previousQuestionSnippet = lastAssistantMsg ? lastAssistantMsg.content.slice(0, 600) : '';
      aiInput = isFinalEvaluation
        ? `Evalúa la respuesta final (pregunta ${currentQuestionNum - 1} de ${totalQuestions}). Pregunta: ${previousQuestionSnippet}. Respuesta del alumno: "${text}".`
        : `Evalúa la pregunta ${currentQuestionNum - 1} de ${totalQuestions} y formula la pregunta ${currentQuestionNum} de ${totalQuestions}. Pregunta previa: ${previousQuestionSnippet}. Respuesta del alumno: "${text}".`;
    } else if (isHighlightRequest) {
      aiInput = 'Extrae las frases clave para subrayar esta tarjeta.';
    } else if (isSummaryRequest) {
      aiInput = 'Resume los puntos clave de esta tarjeta.';
    } else {
      aiInput = text;
    }

    try {
      const topicCandidates = [
        typeof context.current_slug === 'string' ? context.current_slug.trim() : '',
        typeof context.moduleName === 'string' ? context.moduleName.trim() : '',
        typeof context.unitName === 'string' ? context.unitName.trim() : '',
      ].filter((t): t is string => t.length > 0);
      const uniqueTopics = [...new Set(topicCandidates)].slice(0, 20);

      const priorHistory = freshStateUpdated.messages
        .filter(
          (m): m is ChatMessage & { role: 'user' | 'assistant' } =>
            (m.role === 'user' || m.role === 'assistant') &&
            typeof m.content === 'string' &&
            m.content.trim().length > 0 &&
            !m.content.startsWith('⚠️')
        )
        .slice(-7, -1)
        .map((m) => ({
          role: m.role,
          content: m.content.trim().slice(0, 4000),
        }));

      const payload = {
        action: 'chat' as const,
        mode: effectiveMode,
        chatInput: aiInput,
        sessionId,
        ...(cardId ? { card_id: cardId } : {}),
        ...(cardText !== undefined ? { card_text: cardText } : {}),
        ...(priorHistory.length > 0 ? { history: priorHistory } : {}),
        ...(uniqueTopics.length > 0 ? { topics: uniqueTopics } : {}),
      };

      const response = await fetch('/api/cerebro', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const parsedError = await parseApiError(response);
        const userMessage = formatApiErrorForDisplay(parsedError);
        resolvePendingInfo('error', userMessage);
        addMessage({
          role: 'assistant',
          content: `⚠️ ${userMessage}`,
        });
        return;
      }

      const data = await response.json();
      let aiText =
        data.output || data.response || data.text || 'No se pudo procesar la solicitud.';

      // Solo avanzar el contador cuando la respuesta de evaluación se recibió correctamente
      if (isAdvancingTest) {
        set({ testQuestionCount: currentQuestionNum });
      }

      // ── Extraer REFS para subrayado ──
      const refsMatch = aiText.match(/\[\[\s*REFS\s*:\s*([\s\S]*?)\s*\]\]/i);
      if (refsMatch) {
        if (context.targetBlockId) {
          const phrases = refsMatch[1]
            .split(/[|\|]/)
            .map((p: string) => p.trim())
            .filter((p: string) => p.length > 5);
          if (phrases.length > 0) {
            setCardHighlights(context.targetBlockId, phrases);
          }
        }
        aiText = aiText.replace(/\[\[\s*REFS\s*:[\s\S]*?\]\]/gi, '').trim();
      }

      // ── Petición de solo subrayado: cerrar estado explícito y no añadir mensaje al chat ──
      if (isHighlightRequest) {
        resolvePendingInfo('done', 'Subrayado completado.');
        return;
      }

      // ── Marcar tarjeta como resumida ──
      if (isSummaryRequest && context.targetBlockId) {
        markCardSummarized(context.targetBlockId);
      }

      // ── Detectar fin de test ──
      if (aiText.includes('[[COMPLETADO]]')) {
        endTest();
        aiText = aiText.replace(/\[\[COMPLETADO\]\]/gi, '').trim();
      }

      const citations: ChatCitation[] = Array.isArray(data.citations)
        ? (data.citations as ChatCitation[])
        : [];
      resolvePendingInfo('done');
      addMessage({
        role: 'assistant',
        content: aiText,
        ...(citations.length > 0 ? { citations } : {}),
      });
    } catch {
      resolvePendingInfo('error', 'No se pudo completar la solicitud.');
      addMessage({
        role: 'assistant',
        content:
          '⚠️ Lo siento, no se ha podido conectar con el servidor. Puedes volver a intentarlo.',
      });
    } finally {
      setLoading(false);
    }
  },
}));
