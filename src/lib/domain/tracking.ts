import { createClient } from '@/lib/supabase/client';

import { getErrorMessage } from '../shared/errors';

export const trackEvent = async (eventName: string, details: Record<string, unknown> = {}): Promise<void> => {
    try {
        const supabase = createClient();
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
            console.warn('Aviso Tracking (nutricionista.tracking):', error.message);
            return;
        }
        console.log(`Tracked: ${eventName}`, details);
    } catch (err: unknown) {
        console.warn('Aviso Tracking:', getErrorMessage(err));
    }
};
