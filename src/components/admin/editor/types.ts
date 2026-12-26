export type PreviewMode = 'editor' | 'markdown' | 'preview' | boolean;

export interface AdminCardRefSummary {
  id: string;
}

export interface AdminDocument {
  id: string;
  nombre: string;
  carpeta?: string;
  url?: string;
  orden?: number;
  contenido?: string;
  estado?: string;
  verification_report?: Record<string, unknown> | null;
  tarjetas?: AdminCardRefSummary[];
}

export interface AdminCard {
  id: string;
  documento_id?: string;
  titulo: string;
  contenido: string;
  orden: number;
  needs_review?: boolean;
  updated_at?: string;
}

export interface PromptModalState {
  isOpen: boolean;
  title?: string;
  defaultValue?: string;
  onConfirm?: (val: string) => void;
  onCancel?: () => void;
}

export function extractAIText(data: unknown): string {
  if (!data) return '';
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) {
    for (const item of data) {
      const res = extractAIText(item);
      if (res) return res;
    }
    return '';
  }
  if (typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    return (
      extractAIText(obj.output) ||
      extractAIText(obj.text) ||
      extractAIText(obj.content) ||
      extractAIText(obj.response) ||
      extractAIText(obj.message) ||
      extractAIText(obj.reply) ||
      extractAIText(obj.json) ||
      extractAIText(obj.data) ||
      ''
    );
  }
  return '';
}
