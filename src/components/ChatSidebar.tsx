'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useChatStore } from '../store/chatStore';
import ReactMarkdown from 'react-markdown';
import { defaultRemarkPlugins, defaultRehypePlugins } from '@/lib/domain/markdownPlugins';
import { X, CheckCircle, XCircle } from 'lucide-react';

interface ChatSidebarProps {
  unitName?: string;
  moduleName?: string;
  unitSlug?: string;
}

export function stripInternalTags(text: string): string {
    if (!text) return '';
    return text
        .replace(/\[\[\s*CORRECTA\s*:\s*[a-d]\)?\s*\]\]/gi, '')
        .replace(/\[\[\s*COMPLETADO\s*\]\]/gi, '')
        .replace(/\[\[\s*REFS\s*:[\s\S]*?\]\]/gi, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function extractCorrectOptionId(text: string): string | null {
    if (!text) return null;
    const match = text.match(/\[\[\s*CORRECTA\s*:\s*([a-d])\)?\s*\]\]/i);
    return match ? match[1].toLowerCase() : null;
}

export function evaluateOptionSelection(
    selectedOptId: string | undefined,
    aiResponseText: string
): { correctOptId: string | null; isCorrect: boolean | null } {
    const correctOptId = extractCorrectOptionId(aiResponseText);
    if (!selectedOptId || !correctOptId) {
        return { correctOptId, isCorrect: null };
    }
    return { correctOptId, isCorrect: selectedOptId.toLowerCase() === correctOptId };
}

export function extractOptions(
    text: string
): Array<{ id: string; text: string; full: string }> {
    if (!text) return [];
    const lines = text.split('\n');
    const byId = new Map<string, { id: string; text: string; full: string }>();
    const optionRegex = /^[*_\s]*([a-d])[.):-]\s*(.+)/i;

    lines.forEach((line: string) => {
        const cleanLine = line.trim();
        const match = cleanLine.match(optionRegex);
        if (!match) return;
        const id = match[1].toLowerCase();
        const optionText = match[2].replace(/[*_]+$/g, '').trim();
        if (!optionText || byId.has(id)) return;
        byId.set(id, { id, text: optionText, full: cleanLine });
    });

    return [...byId.values()];
}

const ChatSidebar: React.FC<ChatSidebarProps> = ({ unitName, moduleName, unitSlug }) => {
    const { messages, loading, sendMessage, initChatIfNeeded, addMessage, closeChat, isTestActive } = useChatStore();
    const [input, setInput] = useState('');
    const [isAlerting, setIsAlerting] = useState(false);
    const [selectedOptions, setSelectedOptions] = useState<Record<number, string>>({});
    const messagesEndRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        initChatIfNeeded({ 
            role: 'assistant', 
            content: `Hola. Soy el Profesor Alquimia, tu tutor científico. Te acompaño durante tu estudio para resolver dudas sobre el temario.` 
        });
    }, [initChatIfNeeded]);

    const scrollToBottom = () => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    };

    useEffect(scrollToBottom, [messages]);

    const handleProactiveSupport = useCallback((unitId: string) => {
        setIsAlerting(true);
        addMessage({ 
            role: 'assistant', 
            content: `He notado que la evaluación de la ${unitId} está siendo un desafío. ¡No te preocupes! La nutrición clínica requiere tiempo. ¿Quieres que revisemos los conceptos clave de este apartado juntos?`,
        });
        
        // El pulso dura unos segundos para llamar la atención sin molestar
        setTimeout(() => setIsAlerting(false), 5000);
    }, [addMessage]);

    // Subscribirse a notificaciones de fallo (Trigger Proactivo)
    useEffect(() => {
        const supabase = createClient();
        const channel = supabase
            .channel('lms-triggers')
            .on(
                'postgres_changes',
                { event: 'INSERT', schema: 'lmsalquimia', table: 'lms_notifications', filter: 'type=eq.fail_trigger' },
                (payload: { new?: { unit_id?: string } }) => {
                    if (payload.new?.unit_id) {
                        handleProactiveSupport(payload.new.unit_id);
                    }
                }
            )
            .subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
    }, [handleProactiveSupport]);

    const normalizeMarkdown = (text: string) => {
        if (!text) return '';
        return text
            .replace(/([^\n])\n([a-d]\))/gi, '$1\n\n$2')
            .replace(/([^\n])\n(\d+\.)/g, '$1\n\n$2')
            .replace(/([^\n])\n(\*\*[^*])/g, '$1\n\n$2')
            .replace(/([^\n])\n(Pregunta\s+\d)/gi, '$1\n\n$2')
            .replace(/([^\n])\n([^\n])/g, '$1\n\n$2');
    };

    const handleOptionSelect = (msgIndex: number, option: { id: string; text: string }) => {
        if (loading || selectedOptions[msgIndex]) return;
        
        // Guardar la opción pulsada asociada al índice del mensaje en el historial
        setSelectedOptions(prev => ({ ...prev, [msgIndex]: option.id }));
        
        const responseText = `Opción seleccionada: ${option.id}) ${option.text}`;
        
        const currentPath = window.location.pathname;
        const toKebabCase = (str: string) =>
            str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-/]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
        const match = currentPath.match(/^\/leccion\/(.*)/);
        let raw_slug = match ? match[1] : '';
        if (!raw_slug && unitName) raw_slug = unitName.replace(/\.(pdf|PDF|docx|DOCX)$/, '');
        const current_slug = toKebabCase(raw_slug);
        const current_carpeta = current_slug.split('/')[0] || "";

        sendMessage(responseText, {
            isHidden: true,
            isOptionSelect: true,
            isTestContinuation: true,
            current_slug,
            current_carpeta,
            ...(moduleName ? { moduleName } : {}),
            ...(unitName ? { unitName } : {}),
        });
    };

    const handleSend = async (e: React.FormEvent | null, forcedInput: string | null = null) => {
        if (e) e.preventDefault();
        const finalInput = forcedInput || input;
        
        if (!finalInput.trim() || loading) return;

        if (!forcedInput) setInput('');

        // Calculamos el contexto
        const currentPath = window.location.pathname;
        const toKebabCase = (str: string) => {
            return str
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .toLowerCase()
                .replace(/\s+/g, '-')
                .replace(/[^a-z0-9-/]/g, '-')
                .replace(/-+/g, '-')
                .replace(/^-|-$/g, '');
        };

        const match = currentPath.match(/^\/leccion\/(.*)/);
        let raw_slug = match ? match[1] : '';
        if (!raw_slug && unitName) {
            raw_slug = unitName.replace(/\.(pdf|PDF|docx|DOCX)$/, '');
        }

        const current_slug = toKebabCase(raw_slug);
        const current_carpeta = current_slug.split('/')[0] || "";

        // Llamamos a la acción centralizada
        await sendMessage(finalInput, {
            current_slug,
            current_carpeta,
            ...(moduleName ? { moduleName } : {}),
            ...(unitName ? { unitName } : {}),
        });
    };

    return (
        <div className="flex flex-col h-full bg-white relative">
            {/* Header del Tutor */}
            <div className={`h-14 border-b flex items-center px-4 justify-between transition-colors duration-500 ${isAlerting ? 'bg-medical-green-100 border-medical-green-300' : 'bg-medical-green-50/50 border-slate-200'}`}>
                <div className="flex items-center gap-3">
                    <div className="relative">
                        <div className={`w-8 h-8 rounded-full bg-slate-200 border border-slate-300 overflow-hidden ${isAlerting ? 'ring-4 ring-medical-green-400 animate-pulse' : ''}`}>
                             {/* Avatar de Alquimia (Ya generado) */}
                             <div className="w-full h-full bg-medical-green-500 flex items-center justify-center text-white font-bold text-xs">P</div>
                        </div>
                        {isAlerting && <div className="absolute -top-1 -right-1 w-3 h-3 bg-red-500 border-2 border-white rounded-full"></div>}
                    </div>
                    <div className="flex flex-col">
                        <span className="font-bold text-xs text-medical-green-900 tracking-tight">Profesor Alquimia</span>
                        <span className="text-[10px] text-medical-green-600 font-medium">Conectado • IA activa</span>
                    </div>
                </div>

                {/* Botón Volver a la Lección */}
                <button
                    onClick={closeChat}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 shadow-sm transition-all touch-target"
                    title="Cerrar chat y volver a la lección"
                >
                    <X size={15} />
                    <span>Volver</span>
                </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {messages.map((msg, i) => {
                    if (msg.role === 'system_info') {
                        const status = msg.status ?? (i < messages.length - 1 ? 'done' : 'pending');
                        const isFinished = status === 'done';
                        const isError = status === 'error';

                        return (
                            <div key={msg.id ?? i} className="flex justify-center p-4 animate-in fade-in zoom-in duration-500">
                                <div className={`border rounded-2xl px-6 py-4 flex flex-col items-center gap-3 shadow-sm max-w-[80%] transition-all duration-500 ${
                                    isError
                                        ? 'bg-rose-50 border-rose-200'
                                        : isFinished
                                            ? 'bg-white border-medical-green-200'
                                            : 'bg-medical-green-50 border-medical-green-200/50'
                                }`}>
                                    {isError ? (
                                        <XCircle className="w-7 h-7 text-rose-500" aria-hidden="true" />
                                    ) : isFinished ? (
                                        <div className="w-8 h-8 bg-medical-green-500 rounded-full flex items-center justify-center text-white animate-in zoom-in duration-300">
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                                            </svg>
                                        </div>
                                    ) : (
                                        <div className="w-8 h-8 border-3 border-medical-green-500 border-t-transparent rounded-full animate-spin"></div>
                                    )}
                                    <span className={`text-[10px] font-black uppercase tracking-widest text-center ${
                                        isError
                                            ? 'text-rose-700'
                                            : isFinished
                                                ? 'text-medical-green-600'
                                                : 'text-medical-green-700'
                                    }`}>
                                        {isError
                                            ? msg.content
                                            : isFinished
                                                ? (msg.content && msg.content !== 'Analizando contenido para subrayar...' ? msg.content : '¡Acción Completada con Éxito!')
                                                : msg.content}
                                    </span>
                                </div>
                            </div>
                        );
                    }

                    return (
                        <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                            <div className={`max-w-[90%] rounded-2xl p-4 text-sm shadow-sm transition-all overflow-x-auto ${
                                msg.role === 'user' 
                                    ? 'bg-medical-green-500 text-white rounded-tr-none' 
                                    : `rounded-tl-none border ${msg.isProactive ? 'bg-medical-green-50 border-medical-green-200 text-medical-green-900 font-medium' : 'bg-slate-50 text-slate-700 border-slate-200'}`
                            }`}>
                                {msg.role === 'user' ? (
                                    msg.content
                                ) : (
                                    (()=>{
                                        const options = extractOptions(msg.content);
                                        const selectedOptId = selectedOptions[i];
                                        const isInteractive = msg.role === 'assistant' && options.length > 0;

                                        // Buscar la respuesta inmediatamente posterior dada por la IA a esta pregunta
                                        const subsequentMessages = messages.slice(i + 1);
                                        const aiResponseMsg = subsequentMessages.find(m => m.role === 'assistant');
                                        const aiResponseText = aiResponseMsg?.content || '';

                                        // Evaluación determinista únicamente a partir de la etiqueta explícita [[CORRECTA: X]]
                                        const { correctOptId, isCorrect } = evaluateOptionSelection(selectedOptId, aiResponseText);

                                        // Limpiamos etiquetas internas siempre y opciones si hay botones interactivos
                                        let displayContent = stripInternalTags(msg.content);
                                        if (isInteractive) {
                                            displayContent = displayContent.split('\n')
                                                .filter(line => !line.trim().match(/^[*_\s]*([a-d])[.):-]\s*(.*)/i))
                                                .join('\n');
                                        }

                                        return (
                                            <>
                                                <div className="prose prose-sm max-w-none prose-slate 
                                                    prose-p:leading-relaxed prose-p:mb-3 prose-p:mt-0
                                                    prose-strong:text-slate-900 prose-strong:font-bold
                                                    prose-ul:my-2 prose-ul:pl-4 prose-li:my-1
                                                    prose-ol:my-2 prose-ol:pl-4
                                                    prose-pre:bg-slate-800 prose-pre:text-slate-100 prose-pre:rounded-xl
                                                    prose-a:text-medical-green-600 
                                                    [&_table]:w-full [&_table]:border-collapse [&_table]:text-xs
                                                    [&_th]:border-b-2 [&_th]:border-slate-200 [&_th]:py-2 [&_th]:text-left [&_th]:pr-4
                                                    [&_td]:border-b [&_td]:border-slate-100 [&_td]:py-1.5 [&_td]:pr-4
                                                ">
                                                    <ReactMarkdown
                                                        remarkPlugins={defaultRemarkPlugins}
                                                        rehypePlugins={defaultRehypePlugins}
                                                    >
                                                        {normalizeMarkdown(displayContent)}
                                                    </ReactMarkdown>
                                                </div>
                                                
                                                {/* CITAS ESTRUCTURADAS DEL TEMARIO */}
                                                {Array.isArray(msg.citations) && msg.citations.length > 0 && (
                                                    <div className="mt-3 pt-2.5 border-t border-slate-200/70 flex flex-wrap gap-1.5" aria-label="Fuentes citadas">
                                                        {msg.citations.map((cite, citeIdx) => (
                                                            <span
                                                                key={`${cite.documento_id || cite.titulo}-${cite.pagina_inicio}-${citeIdx}`}
                                                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[10px] font-semibold text-slate-600"
                                                                title={cite.unidad || cite.titulo}
                                                            >
                                                                <span className="truncate max-w-[160px]">{cite.titulo || cite.unidad}</span>
                                                                <span className="text-slate-400">· pág. {cite.pagina_inicio}</span>
                                                            </span>
                                                        ))}
                                                    </div>
                                                )}

                                                {/* BOTONES INTERACTIVOS A/B/C/D */}
                                                {isInteractive && (
                                                    <div className="mt-4 flex flex-col gap-2 animate-in fade-in slide-in-from-bottom-2 duration-500">
                                                        {options.map((opt) => {
                                                             const isSelected = selectedOptId === opt.id;
                                                             const isAnswered = Boolean(selectedOptId);
                                                             const isThisTheCorrectOption =
                                                                 isAnswered &&
                                                                 correctOptId !== null &&
                                                                 isCorrect === false &&
                                                                 correctOptId === opt.id;

                                                             let buttonStyle = 'bg-white border-slate-200 text-slate-700 hover:border-medical-green-500 hover:bg-medical-green-50';
                                                             let badgeStyle = 'bg-slate-100 text-slate-400 group-hover:bg-medical-green-500 group-hover:text-white';
                                                             let icon = null;

                                                             if (isSelected) {
                                                                 if (!aiResponseText) {
                                                                     // Mientras se procesa la respuesta
                                                                     buttonStyle = 'bg-medical-green-50 border-medical-green-500 text-medical-green-900 font-bold ring-2 ring-medical-green-500/20 animate-pulse';
                                                                     badgeStyle = 'bg-medical-green-500 text-white';
                                                                 } else if (isCorrect === true) {
                                                                     // Respuesta correcta elegida (etiqueta explícita validada)
                                                                     buttonStyle = 'bg-emerald-50 border-emerald-500 text-emerald-900 font-bold shadow-md ring-2 ring-emerald-500/20';
                                                                     badgeStyle = 'bg-emerald-600 text-white';
                                                                     icon = <CheckCircle size={16} className="text-emerald-600 shrink-0 ml-auto" />;
                                                                 } else if (isCorrect === false) {
                                                                     // Respuesta incorrecta elegida (etiqueta explícita validada)
                                                                     buttonStyle = 'bg-rose-50 border-rose-400 text-rose-900 font-bold shadow-md ring-2 ring-rose-400/20';
                                                                     badgeStyle = 'bg-rose-600 text-white';
                                                                     icon = <XCircle size={16} className="text-rose-600 shrink-0 ml-auto" />;
                                                                 } else {
                                                                     // Sin etiqueta [[CORRECTA: X]] validada: estado neutro
                                                                     buttonStyle = 'bg-slate-100 border-slate-300 text-slate-800 font-bold';
                                                                     badgeStyle = 'bg-slate-500 text-white';
                                                                 }
                                                             } else if (isThisTheCorrectOption) {
                                                                 // Opción correcta resaltada (Highlight en Verde) junto a la respuesta fallada
                                                                 buttonStyle = 'bg-emerald-50/90 border-emerald-500 text-emerald-900 font-bold shadow-md ring-2 ring-emerald-500/30 animate-in fade-in duration-300';
                                                                 badgeStyle = 'bg-emerald-600 text-white';
                                                                 icon = (
                                                                     <div className="flex items-center gap-1.5 ml-auto shrink-0">
                                                                         <span className="text-[10px] uppercase tracking-wider font-extrabold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-md">Correcta</span>
                                                                         <CheckCircle size={16} className="text-emerald-600" />
                                                                     </div>
                                                                 );
                                                             } else if (isAnswered) {
                                                                 buttonStyle = 'bg-slate-50/50 border-slate-100 text-slate-400 opacity-60 pointer-events-none';
                                                                 badgeStyle = 'bg-slate-100 text-slate-300';
                                                             }

                                                             return (
                                                                 <button
                                                                     key={opt.id}
                                                                     disabled={isAnswered || loading}
                                                                     onClick={() => handleOptionSelect(i, opt)}
                                                                     className={`w-full text-left p-3 rounded-xl border transition-all text-xs font-medium shadow-sm group flex gap-3 items-center ${buttonStyle}`}
                                                                 >
                                                                     <span className={`w-6 h-6 rounded-lg flex items-center justify-center font-bold transition-colors uppercase shrink-0 ${badgeStyle}`}>
                                                                         {opt.id}
                                                                     </span>
                                                                     <span className="flex-1 leading-tight">{opt.text}</span>
                                                                     {icon}
                                                                 </button>
                                                             );
                                                         })}
                                                    </div>
                                                )}

                                                {/* BOTÓN SIGUIENTE PREGUNTA (Si el test está activo y no hay opciones a/b/c/d en pantalla) */}
                                                {isTestActive && !isInteractive && !loading && i === messages.length - 1 && (
                                                    <div className="mt-4 animate-in fade-in slide-in-from-bottom-2 duration-500">
                                                        <button
                                                            onClick={() => sendMessage('Siguiente pregunta', { isTestContinuation: true })}
                                                            className="w-full py-2.5 px-4 rounded-xl bg-medical-green-500 hover:bg-medical-green-600 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition-all"
                                                        >
                                                            <span>Siguiente Pregunta</span>
                                                            <span>→</span>
                                                        </button>
                                                    </div>
                                                )}
                                            </>
                                        );
                                    })()
                                )}
                            </div>
                        </div>
                    );
                })}
                {loading && (
                    <div className="flex justify-start animate-in fade-in">
                        <div className="bg-slate-50 border border-slate-100 rounded-2xl p-3 rounded-tl-none flex gap-1">
                            <div className="w-1.5 h-1.5 bg-medical-green-300 rounded-full animate-bounce"></div>
                            <div className="w-1.5 h-1.5 bg-medical-green-300 rounded-full animate-bounce [animation-delay:0.2s]"></div>
                            <div className="w-1.5 h-1.5 bg-medical-green-300 rounded-full animate-bounce [animation-delay:0.4s]"></div>
                        </div>
                    </div>
                )}
                <div ref={messagesEndRef} />
            </div>

            <div className="p-4 border-t border-slate-100 bg-white">
                <form onSubmit={handleSend} className="relative">
                    <input 
                        type="text" 
                        value={input}
                        disabled={loading}
                        onChange={(e) => setInput(e.target.value)}
                        placeholder="Preguntar al Tutor IA..."
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 pr-12 text-sm focus:outline-none focus:ring-2 focus:ring-medical-green-500/20 focus:border-medical-green-500 transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                    />
                    <button 
                        type="submit"
                        disabled={loading || !input.trim()}
                        aria-label="Enviar mensaje al Tutor IA"
                        title="Enviar mensaje"
                        className="absolute right-2 top-1.5 p-1.5 text-medical-green-600 hover:bg-medical-green-50 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                        </svg>
                    </button>
                </form>
            </div>
        </div>
    );
};

export default ChatSidebar;
