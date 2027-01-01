import { supabase } from '../shared/supabase';

export const trackEvent = async (eventName: string, details: Record<string, unknown> = {}): Promise<void> => {
    try {
        const { error } = await supabase
            .schema('nutricionista')
            .from('tracking')
            .insert([
                {
                    event_name: eventName,
                    details: details,
                    timestamp: new Date().toISOString()
                }
            ]);

        if (error) {
            return;
        }
    } catch {
        // El tracking es best-effort y nunca debe interrumpir la sesión de estudio.
    }
};
