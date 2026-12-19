import { NextResponse } from 'next/server';
import { verifyBearerToken } from '@/lib/auth';
import { preGenerateScenarios, summarize } from '@/lib/pre-generate';

// Runs daily (despite the path name, kept so the cron URL doesn't change). Each run fills the
// earliest missing date in the next 7 days with one scenario: a Claude generation can take
// several minutes, so a whole week no longer fits in one 300s invocation.
export const maxDuration = 300;

export async function GET(req: Request) {
    if (!verifyBearerToken(req.headers.get('authorization'), process.env.CRON_SECRET)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        // Runs at 3 AM UTC, before the 6 AM daily-challenge send, so today is filled first if missing.
        const results = await preGenerateScenarios({ days: 7, limit: 1 });
        return NextResponse.json({ success: true, summary: summarize(results), results });
    } catch (error) {
        console.error('Daily pre-generation cron failed:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
