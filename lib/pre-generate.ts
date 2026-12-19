import { and, desc, gte, lte } from 'drizzle-orm';
import { db } from './db';
import { scenarios, generateScenarioSlug } from './schema';
import { generateDailyScenario } from './ai';
import { getDailyStrategy } from './content-strategy';

// One Claude generation can take several minutes, and a function invocation is capped at
// maxDuration (300s). So each call generates at most `limit` scenarios (default 1) and the
// rest of the window is filled by later calls; dates that already have a scenario are skipped.
export const DEFAULT_GENERATION_LIMIT = 1;

export type PreGenerateResult = {
    date: string;
    status: 'generated' | 'skipped' | 'deferred' | 'error';
    title?: string;
    slug?: string;
    error?: string;
};

export function startOfDay(date: Date): Date {
    const d = new Date(date);
    d.setUTCHours(0, 0, 0, 0);
    return d;
}

export function endOfDay(date: Date): Date {
    const d = new Date(date);
    d.setUTCHours(23, 59, 59, 999);
    return d;
}

export function addDays(date: Date, days: number): Date {
    const d = new Date(date);
    d.setUTCDate(d.getUTCDate() + days);
    return d;
}

async function getRecentScenarioTitles(days: number): Promise<string[]> {
    const since = addDays(new Date(), -days);
    const rows = await db.select({ title: scenarios.title })
        .from(scenarios)
        .where(gte(scenarios.generatedAt, since))
        .orderBy(desc(scenarios.generatedAt))
        .all();
    return rows.map(r => r.title);
}

/**
 * Fills missing scenarios in the window [startDate, startDate + days), earliest date first,
 * generating at most `limit` of them. Dates past the limit are reported as 'deferred'.
 */
export async function preGenerateScenarios(opts: {
    days: number;
    startDate?: Date;
    force?: boolean;
    limit?: number;
}): Promise<PreGenerateResult[]> {
    const { days, startDate = new Date(), force = false, limit = DEFAULT_GENERATION_LIMIT } = opts;
    const results: PreGenerateResult[] = [];
    const recentTitles = await getRecentScenarioTitles(30);
    let attempted = 0;

    for (let i = 0; i < days; i++) {
        const targetDate = addDays(startDate, i);
        const dateStr = targetDate.toISOString().split('T')[0];
        const dayStart = startOfDay(targetDate);

        if (!force) {
            const existing = await db.select({ id: scenarios.id })
                .from(scenarios)
                .where(and(
                    gte(scenarios.scheduledFor, dayStart),
                    lte(scenarios.scheduledFor, endOfDay(targetDate)),
                ))
                .get();
            if (existing) {
                results.push({ date: dateStr, status: 'skipped', title: 'Already exists' });
                continue;
            }
        }

        if (attempted >= limit) {
            results.push({ date: dateStr, status: 'deferred' });
            continue;
        }
        attempted++;

        try {
            const strategy = getDailyStrategy(targetDate);
            const scenario = await generateDailyScenario(strategy, targetDate, recentTitles);
            const slug = generateScenarioSlug(scenario.problem.title, targetDate);
            recentTitles.push(scenario.problem.title);

            await db.insert(scenarios).values({
                slug,
                title: scenario.problem.title,
                content: JSON.stringify(scenario),
                theme: strategy.theme.id,
                problemType: strategy.problemType,
                focusArea: strategy.focusArea,
                scheduledFor: dayStart,
                scenarioStatus: 'pending',
            }).run();

            results.push({ date: dateStr, status: 'generated', title: scenario.problem.title, slug });
        } catch (err) {
            results.push({ date: dateStr, status: 'error', error: String(err) });
        }
    }

    return results;
}

export function summarize(results: PreGenerateResult[]) {
    const count = (s: PreGenerateResult['status']) => results.filter(r => r.status === s).length;
    return {
        generated: count('generated'),
        skipped: count('skipped'),
        deferred: count('deferred'),
        errors: count('error'),
        total: results.length,
    };
}
