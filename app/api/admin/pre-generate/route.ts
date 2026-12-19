import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { scenarios } from '@/lib/schema';
import { and, gte, lte } from 'drizzle-orm';
import { verifyBearerToken } from '@/lib/auth';
import {
    DEFAULT_GENERATION_LIMIT, preGenerateScenarios, summarize, addDays, startOfDay, endOfDay,
} from '@/lib/pre-generate';

export const maxDuration = 300; // one Claude generation can take several minutes

// POST: Generate missing scenarios for upcoming days. Each call generates at most `limit`
// scenarios (default 1, max 2): one Claude generation can take several minutes and the
// function is capped at 300s. Call again to fill the remaining ('deferred') dates.
export async function POST(req: Request) {
    if (!verifyBearerToken(req.headers.get('authorization'), process.env.CRON_SECRET)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const body = await req.json().catch(() => ({}));
        const days = Math.min(body.days || 7, 14); // Cap at 14 days
        const startDate = body.startDate ? new Date(body.startDate) : new Date();
        if (Number.isNaN(startDate.getTime())) {
            return NextResponse.json({ error: 'Invalid startDate' }, { status: 400 });
        }
        const limit = Math.max(1, Math.min(Number(body.limit) || DEFAULT_GENERATION_LIMIT, 2));

        const results = await preGenerateScenarios({ days, startDate, force: body.force === true, limit });

        return NextResponse.json({
            success: true,
            summary: summarize(results),
            results,
        });
    } catch (error) {
        console.error('Pre-generation failed:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

// GET: Check status of upcoming pre-generated scenarios
export async function GET(req: Request) {
    if (!verifyBearerToken(req.headers.get('authorization'), process.env.CRON_SECRET)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const today = new Date();
    const upcoming: Array<{ date: string; hasScenario: boolean; title?: string; status?: string }> = [];

    for (let i = 0; i < 7; i++) {
        const targetDate = addDays(today, i);
        const dateStr = targetDate.toISOString().split('T')[0];
        const dayStart = startOfDay(targetDate);
        const dayEnd = endOfDay(targetDate);

        const existing = await db.select({
            title: scenarios.title,
            scenarioStatus: scenarios.scenarioStatus,
        })
            .from(scenarios)
            .where(and(
                gte(scenarios.scheduledFor, dayStart),
                lte(scenarios.scheduledFor, dayEnd),
            ))
            .get();

        upcoming.push({
            date: dateStr,
            hasScenario: !!existing,
            title: existing?.title,
            status: existing?.scenarioStatus ?? undefined,
        });
    }

    const ready = upcoming.filter(d => d.hasScenario).length;

    return NextResponse.json({
        upcoming,
        summary: { ready, missing: 7 - ready },
    });
}
