// parse_team.ts — SalarySwish team page → team-only JSON (team cap data only)
//
// DESCRIPTION:
//   Parses NBA team salary cap data from SalarySwish team pages into a structured JSON format.
//   Extracts roster, cap holds, exceptions, and comprehensive salary cap totals.
//   NOTE: Draft picks are now handled by separate RealGM scraper (realgm_draft_picks.ts)
//
// RUN:
//   npm pkg set scripts.parse="tsx team-scrape/team-data/scripts/parse_team.ts"
//   TEAM_URL="https://www.salaryswish.com/teams/lakers" TEAM_CODE="LAL" SEASON="2025-26" npm run parse
//
// Optional: enrich draft picks with data from SalarySwish pick detail pages
//   ENRICH_DRAFT=1 TEAM_URL=... TEAM_CODE=... SEASON=... npm run parse
//
// FEATURES:
//   - Parses active roster (14-15 players) with player names and URLs
//   - Extracts cap holds (RFAs, UFAs, FA cap holds, draft picks)
//   - Parses signing exceptions (MLE, BAE, Room) and trade exceptions (TPE)
//   - Extracts draft picks with status (own/outgoing/contested), protections, and trade dates
//   - Captures comprehensive totals: salary, cap space, tax, aprons, roster counts
//   - Optional enrichment from SalarySwish detail pages
//
// OUTPUT:
//   ../_artifacts/output/team-data/team_{CODE}.json - Structured JSON matching team_scrape_schema.ts
//
// Requires: cheerio, got

import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import got from 'got';
import type { Element, AnyNode } from 'domhandler';
import { mleSlotForAmount } from './mleSlot';

type Money = number;

const norm = (s: string) => (s || '').replace(/\s+/g, ' ').trim();
const moneyNum = (s?: string) => {
  if (!s) return undefined;
  const v = Number(s.replace(/[$,]/g, ''));
  return Number.isFinite(v) ? v : undefined;
};
const absoluteUrl = (
  href: string | undefined,
  base = 'https://www.salaryswish.com'
) => (href ? new URL(href, base).toString() : undefined);

function findHeading(
  $: cheerio.CheerioAPI,
  tag: 'h3' | 'h5',
  includes: string
) {
  const needle = includes.toLowerCase();
  const nodes = $(tag);
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes.eq(i);
    if (norm(el.text()).toLowerCase().includes(needle)) return el;
  }
  return null;
}
function forwardUntilNextH3($: cheerio.CheerioAPI, start: cheerio.Cheerio<AnyNode>) {
  const out: Element[] = [];
  let cur = start.next();
  while (cur.length) {
    const node = cur.get(0);
    const tag = node && 'name' in node ? (node as Element).name?.toLowerCase?.() : undefined;
    if (tag === 'h3') break;
    if (node) out.push(node as Element);
    cur = cur.next();
  }
  return $(out);
}

/** optional enrichment of draft pick from its SalarySwish detail page */
async function enrichDraftPickFromDetail(url: string) {
  const html = await got(url, { timeout: { request: 15000 } }).text();
  const $d = cheerio.load(html);
  const text = norm($d('body').text());

  const currentOwner = text.match(/Current Owner:\s*([A-Z]{2,3})/i)?.[1];
  const originalTeam = text.match(/Original Team:\s*([A-Z]{2,3})/i)?.[1];
  const via = text.match(/\bvia\s+([A-Z]{2,3})\b/i)?.[1];

  const protections =
    text
      .match(
        /(top-\d+\s*protected|lottery protected|unprotected|swap rights)/gi
      )
      ?.join(', ') || undefined;
  const conveysIf = text.match(/conveys if[^.]*\./i)?.[0];

  return { currentOwner, originalTeam, via, protections, conveysIf };
}

/* ------------------------------------------------------------------------ */

export async function parseTeamHtml(html: string, context: { url: string; team: string; season: string; asOf: string; capturedAt?: string; collectCharges?: boolean }) {
  const TEAM_URL = context.url;
  const TEAM_CODE = context.team;
  const SEASON = context.season;
  const ENRICH_DRAFT = false;
  const $ = cheerio.load(html);

  // --- Team identity ---
  const teamName = $('h1').first().text().trim();
  const teamCode = TEAM_CODE;
  const season = SEASON;

  // --- Totals (from <h5> headings) ---
  const totalsBox: any = {};
  $('h5').each((_, el) => {
    const raw = norm($(el).text());
    const t = raw.toUpperCase();

    const valAfterColon = (text: string) => {
      const idx = text.indexOf(':');
      return idx >= 0 ? moneyNum(text.slice(idx + 1)) : undefined;
    };

    if (t.includes('TEAM SALARY ROOM'))
      totalsBox.teamSalaryRoom = valAfterColon(raw);
    else if (t.includes('TEAM SALARY'))
      totalsBox.totalSalary = valAfterColon(raw);
    else if (t.includes('CAP HIT')) totalsBox.capHit = valAfterColon(raw);
    else if (t.includes('CAP ROOM')) totalsBox.capSpace = valAfterColon(raw);
    else if (t.includes('LUXURY TAX ROOM'))
      totalsBox.luxuryTaxRoom = valAfterColon(raw);
    else if (t.includes('1ST APRON ROOM'))
      totalsBox.firstApronRoom = valAfterColon(raw);
    else if (t.includes('2ND APRON ROOM'))
      totalsBox.secondApronRoom = valAfterColon(raw);
    else if (t.includes('HARD CAPPED')) {
      const detail = raw.split(':').slice(1).join(':').trim();
      const normalized = detail.toLowerCase();
      totalsBox.hardCapLevel = normalized.startsWith('1st')
        ? 'firstApron'
        : normalized.startsWith('2nd')
          ? 'secondApron'
          : 'none';
      totalsBox.hardCapDetail = detail || undefined;
    }
  });

  // Also capture additional totals from stats table if present
  const statsTable = $('.sw_teamProfileStats__table');
  if (statsTable.length) {
    statsTable.find('tbody tr').each((_, tr) => {
      const rowTitle = norm(
        $(tr).find('.sw_teamProfileStats__table_rowTitle').text()
      ).toUpperCase();
      const cells = $(tr).find('td');
      const firstDataCell = cells.eq(6); // Cell 6 is the first season data (cell 5 is the row title)
      const value = norm(firstDataCell.text());

      if (rowTitle.includes('ROSTER SIZE') && !rowTitle.includes('&')) {
        const match = value.match(/^\d+/);
        totalsBox.rosterCount = match ? Number(match[0]) : undefined;
      } else if (rowTitle.includes('TWO-WAY CONTRACTS')) {
        const match = value.match(/^\d+/);
        totalsBox.twoWayCount = match ? Number(match[0]) : undefined;
      } else if (
        rowTitle.includes('ROSTER CAP HIT') &&
        !rowTitle.includes('DEAD')
      ) {
        totalsBox.activeSalary = moneyNum(value);
      } else if (rowTitle.includes('DEAD CAP HIT')) {
        totalsBox.deadCapTotal = moneyNum(value);
      } else if (rowTitle === 'TEAM SALARY') {
        totalsBox.totalSalary = moneyNum(value);
      } else if (rowTitle === 'HOLDS') {
        totalsBox.capHoldsTotal = moneyNum(value);
      } else if (rowTitle.includes('INCOMPLETE ROSTER CHARGE')) {
        totalsBox.incompleteRosterCharges = moneyNum(value);
      } else if (rowTitle === 'GUARANTEED') {
        totalsBox.guaranteedSalary = moneyNum(value);
      } else if (rowTitle.includes('LIKELY INCENTIVE')) {
        totalsBox.likelyIncentives = moneyNum(value);
      } else if (rowTitle.includes('UNLIKELY INCENTIVE')) {
        totalsBox.unlikelyIncentives = moneyNum(value);
      }
    });
  }

  // Capture cap/tax/apron lines from detailed stats
  $('.sw_teamProfileStats__table')
    .find('tbody tr')
    .each((_, tr) => {
      const rowTitle = norm(
        $(tr).find('.sw_teamProfileStats__table_rowTitle').text()
      ).toUpperCase();
      const cells = $(tr).find('td');
      const firstDataCell = cells.eq(6); // Cell 6 is first season data
      const value = norm(firstDataCell.text());

      if (rowTitle === 'CAP') {
        totalsBox.salaryCap = moneyNum(value);
      } else if (rowTitle === 'CAP ROOM') {
        // Cap room from stats table (alternative to h5)
        const capRoom = moneyNum(value);
        if (capRoom !== undefined && totalsBox.capSpace === undefined) {
          totalsBox.capSpace = capRoom;
        }
      } else if (rowTitle === 'LUXURY TAX') {
        totalsBox.luxuryTaxLine = moneyNum(value);
      } else if (rowTitle === 'LUXURY TAX ROOM') {
        const taxRoom = moneyNum(value);
        if (taxRoom !== undefined) {
          totalsBox.luxuryTaxRoom = taxRoom;
        }
      } else if (rowTitle === 'APRON') {
        totalsBox.firstApronLine = moneyNum(value);
      } else if (rowTitle === '2ND APRON') {
        totalsBox.secondApronLine = moneyNum(value);
      } else if (rowTitle === 'APRON ROOM') {
        const apronRoom = moneyNum(value);
        if (apronRoom !== undefined && totalsBox.firstApronRoom === undefined) {
          totalsBox.firstApronRoom = apronRoom;
        }
      } else if (rowTitle === '2ND APRON ROOM') {
        const apronRoom2 = moneyNum(value);
        if (
          apronRoom2 !== undefined &&
          totalsBox.secondApronRoom === undefined
        ) {
          totalsBox.secondApronRoom = apronRoom2;
        }
      }
    });

  // --- Signing Exceptions (h3 SIGNING EXCEPTIONS → UL) ---
  let mle: any = null,
    taxpayerMle: any = null,
    bae: any = null,
    room: any = null;
  {
    const h3 = findHeading($, 'h3', 'SIGNING EXCEPTIONS');
    if (h3) {
      const lis = h3.nextAll('ul').first().find('li');
      lis.each((_, li) => {
        const text = norm($(li).text());
        const m = text.match(
          /^(Bi-Annual|Mid-Level|Room):\s*\$?([\d,]+)\s*of\s*\$?([\d,]+)/i
        );
        if (!m) return;
        const kind = m[1].toLowerCase();
        const remaining = moneyNum(m[2]);
        const total = moneyNum(m[3]);
        const used =
          total != null && remaining != null ? total - remaining : undefined;
        const base = {
          totalAmount: total,
          usedAmount: used,
          remainingAmount: remaining,
          available: (remaining || 0) > 0,
        };
        if (kind.startsWith('bi-')) bae = base;
        else if (kind.startsWith('mid-')) {
          // The page does not name the MLE type; its total does (one official
          // amount per type per season). Never default a type.
          const mleSlot = mleSlotForAmount(SEASON, total);
          if (!mleSlot) {
            throw new Error(
              `${teamCode}: Mid-Level total ${total} matches no official ${SEASON} MLE amount`
            );
          }
          const entry = { type: mleSlot.type, ...base };
          if (mleSlot.slot === 'mle') mle = entry;
          else if (mleSlot.slot === 'taxpayerMle') taxpayerMle = entry;
          else if (room) {
            throw new Error(`${teamCode}: both a Room line and a Room-sized Mid-Level are listed`);
          } else room = entry;
        } else if (kind.startsWith('room')) {
          if (room) {
            throw new Error(`${teamCode}: both a Room line and a Room-sized Mid-Level are listed`);
          }
          room = base;
        }
      });
    }
  }

  // --- Trade Exceptions (wrapper under h3 TRADE EXCEPTIONS) ---
  const tpe: Array<{
    id: string;
    totalAmount?: Money;
    usedAmount?: Money;
    remainingAmount?: Money;
    createdFrom?: string;
    expiresOn?: string;
  }> = [];
  {
    const h3 = findHeading($, 'h3', 'TRADE EXCEPTIONS');
    if (h3) {
      const sib = forwardUntilNextH3($, h3);
      const wrapper = sib
        .filter((_, el) => $(el).is('div.sw_table__tradeExptn_wrapper'))
        .first();
      if (wrapper.length) {
        const seen = new Set<any>();
        wrapper.find('a[href^="/players/"]').each((i, a) => {
          const row = $(a).closest('div, tr, li');
          const key = row.get(0);
          if (!key || seen.has(key)) return;
          seen.add(key);

          const player = norm($(a).text());
          const text = norm(row.text());
          const monies = text.match(/\$[\d,]+/g) || []; // [$exception, $used, $remaining]
          const dates = text.match(/[A-Z][a-z]+ \d{1,2}, \d{4}/g) || []; // [start, end]
          const exception = monies[0]
            ? Number(monies[0].replace(/[$,]/g, ''))
            : undefined;
          const used = monies[1]
            ? Number(monies[1].replace(/[$,]/g, ''))
            : undefined;
          const remaining = monies[2]
            ? Number(monies[2].replace(/[$,]/g, ''))
            : undefined;
          const end = dates[1];

          if (exception != null || remaining != null) {
            tpe.push({
              id: `TPE-${teamCode}-${end || 'NA'}-${tpe.length + 1}`,
              totalAmount: exception,
              usedAmount: used,
              remainingAmount: remaining,
              createdFrom: player || undefined,
              expiresOn: end,
            });
          }
        });
      }
    }
  }

  // --- Cap Holds (multiple tables under h3 HOLDS) ---
  let hasCurrentCapHoldColumn = false;
  const capHolds: Array<{
    displayName: string;
    capHoldAmount: number;
    type?: 'UFA' | 'RFA' | 'Two-way' | 'Draft Pick' | 'FA Cap Hold' | 'Other';
    rights?: 'Bird' | 'Early Bird' | 'Non-Bird';
    notes?: string;
    playerId?: string;
    sourceUrl?: string;
    season?: string;
  }> = [];
  {
    const h3 = findHeading($, 'h3', 'HOLDS');
    if (h3) {
      const block = forwardUntilNextH3($, h3);
      const tables = block.find('table'); // Tables are inside divs, use find() not filter()

      // Process each table separately
      tables.each((_, table) => {
        const tbl = $(table);
        const thead = norm(tbl.find('thead').text());

        // Determine table type from header
        let tableType: 'RFA' | 'UFA' | 'Draft Pick' | 'FA Cap Hold' | 'Other' =
          'Other';
        if (/RFAs/i.test(thead)) tableType = 'RFA';
        else if (/UFAs/i.test(thead)) tableType = 'UFA';
        else if (/2nd Rd Picks/i.test(thead)) tableType = 'Draft Pick';
        else if (/FA Cap Hold/i.test(thead)) tableType = 'FA Cap Hold';

        const thTexts = tbl
          .find('thead th')
          .map((i, th) => norm($(th).text()))
          .get();

        if (thTexts.includes(season)) hasCurrentCapHoldColumn = true;
        const firstSeasonIdx = thTexts.findIndex((text) =>
          /^\d{4}-\d{2}$/.test(text)
        );

        tbl.find('tbody tr').each((_, tr) => {
          const tds = $(tr).find('td');
          if (!tds.length) return;

          const nameCell = tds.eq(0);
          const name = norm(
            $(tr).find('a[href^="/players/"]').first().text() || nameCell.text()
          );
          if (!name || /^total$/i.test(name)) {
            return;
          }

          const href = $(tr).find('a[href^="/players/"]').first().attr('href');

          let chosenSeason: string | null = null;
          let amount: number | undefined;

          if (firstSeasonIdx >= 0) {
            for (
              let col = firstSeasonIdx;
              col < thTexts.length && chosenSeason === null;
              col += 1
            ) {
              const td = tds.eq(col);
              if (!td.length) continue;
              const val = moneyNum(
                norm(td.find('.cap_hit.team_salary_data').first().text())
              );
              if (val && val > 0) {
                chosenSeason = thTexts[col];
                amount = val;
              }
            }
          }

          if (!chosenSeason || !amount) {
            const unqualifiedAmount = moneyNum(
              norm($(tr).find('.cap_hit.team_salary_data').first().text())
            );
            if (unqualifiedAmount && unqualifiedAmount > 0) {
              throw new Error('Cap-hold amount lacks an explicit supplied season');
            }
          }

          const meta = norm($(tr).text()).toLowerCase();

          if (chosenSeason && amount && amount > 0) {
            capHolds.push({
              playerId: undefined,
              displayName: name,
              sourceUrl: href ? absoluteUrl(href) : undefined,
              capHoldAmount: amount,
              type: tableType,
              rights: /early bird/i.test(meta)
                ? 'Early Bird'
                : /non-?bird/i.test(meta)
                  ? 'Non-Bird'
                  : /bird/i.test(meta)
                    ? 'Bird'
                    : undefined,
              season: chosenSeason,
              notes: undefined,
            });
          }
        });
      });
    }
  }

  // --- Dead Cap (per-player, multi-year — under h3 "DEAD CAP") ---
  // SalarySwish lists each waived/stretched/expired player in a roster-style
  // table with one column per future season. We capture every player and all of
  // their non-zero per-year cap hits so the Architect can sum dead money the
  // same way it sums active salaries and cap holds.
  type DeadCapYear = { season: string; amount: number; isStretched?: boolean };
  const deadCap: Array<{
    displayName: string;
    sourceUrl?: string;
    playerId?: string;
    reason?: 'waived' | 'stretched' | 'buyout' | 'provision' | 'other';
    tenDay?: true;
    amountByYear: DeadCapYear[];
  }> = [];
  {
    const h3 = findHeading($, 'h3', 'DEAD CAP');
    if (h3) {
      const block = forwardUntilNextH3($, h3);
      const tables = block.find('table.sw_teamProfileRosterSection__table');

      tables.each((_, table) => {
        const tbl = $(table);
        const thTexts = tbl
          .find('thead th')
          .map((i, th) => norm($(th).text()))
          .get();

        // Year columns are the headers shaped like "2025-26".
        const yearCols: Array<{ idx: number; season: string }> = [];
        thTexts.forEach((text, idx) => {
          if (/^\d{4}-\d{2}$/.test(text)) yearCols.push({ idx, season: text });
        });
        if (!yearCols.length) return;

        // The first header cell labels the group (e.g. "Stretched", "Waived",
        // "Expired (4 - $410,246)") which tells us why the money is dead.
        const groupLabel = (thTexts[0] || '').toLowerCase();
        const isStretchedGroup = /stretch/.test(groupLabel);
        const reason: (typeof deadCap)[number]['reason'] = isStretchedGroup
          ? 'stretched'
          : /waiv/.test(groupLabel)
            ? 'waived'
            : /buy ?out/.test(groupLabel)
              ? 'buyout'
              : 'other';

        tbl.find('tbody tr').each((__, tr) => {
          const tds = $(tr).find('td');
          if (!tds.length) return;

          const anchor = $(tr).find('a[href^="/players/"]').first();
          const name = norm(anchor.text() || tds.eq(0).text());
          if (!name || /^total$/i.test(name)) return;
          const href = anchor.attr('href');

          const amountByYear: DeadCapYear[] = [];
          for (const { idx, season: yr } of yearCols) {
            const cell = tds.eq(idx);
            if (!cell.length) continue;
            const amount = moneyNum(
              norm(cell.find('.cap_hit.team_salary_data').first().text())
            );
            if (amount && amount > 0) {
              amountByYear.push(
                isStretchedGroup
                  ? { season: yr, amount, isStretched: true }
                  : { season: yr, amount }
              );
            }
          }

          if (amountByYear.length) {
            deadCap.push({
              playerId: undefined,
              displayName: name,
              sourceUrl: href ? absoluteUrl(href) : undefined,
              reason,
              ...(context.collectCharges &&
              /^10[ -]?day$/i.test(norm(tds.filter('.con_d').text()))
                ? { tenDay: true as const }
                : {}),
              amountByYear,
            });
          }
        });
      });
    }
  }

  const draftPicks: Array<{
    year: number;
    round: 1 | 2;
    status: 'own' | 'outgoing' | 'contested' | 'unknown';
    pickNumber?: number;
    detailUrl?: string;
    title?: string;
    contendingTeams?: string[];
    tradedOn?: string;
    currentOwner?: string;
    originalTeam?: string;
    via?: string;
    protections?: string;
    conveysIf?: string;
  }> = [];
  if (process.env.INCLUDE_SALARYSWISH_DRAFT === '1') {
    const tbl = $('#sw_teamProfile__draftTable');
    if (tbl.length) {
      const years = tbl
        .find('thead th')
        .map((i, th) => (i ? Number($(th).text().trim()) : NaN))
        .get()
        .slice(1)
        .filter((n: any) => Number.isFinite(n));

      tbl.find('tbody tr').each((_, tr) => {
        const tds = $(tr).find('td');
        if (tds.length < 2) return;

        const round: 1 | 2 = /2/.test($(tds[0]).text()) ? 2 : 1;

        for (let j = 1; j < tds.length; j++) {
          const year = years[j - 1];
          if (!year) continue;
          const td = $(tds[j]);

          const q = td.find('.q').first();
          const title = (q.attr('title') || '').trim();
          const detailUrl = absoluteUrl(td.find('a').first().attr('href'));

          const isTraded =
            td.find('.d_pick_traded').length > 0 || /traded/i.test(title);
          const isContested =
            td.find('.sw_teamProfile__draftPick_inContention').length > 0 ||
            /in contention/i.test(title);
          const hasPickUI = td.find('.d_pick, img, a').length > 0;

          const status: 'own' | 'outgoing' | 'contested' | 'unknown' = isTraded
            ? 'outgoing'
            : isContested
              ? 'contested'
              : hasPickUI
                ? 'own'
                : 'unknown';

          const mPick = (detailUrl || '').match(/[?&]pick=(\d+)/);
          const pickNumber = mPick ? Number(mPick[1]) : undefined;

          let contendingTeams: string[] | undefined;
          const mTeams = title.match(/Contending teams:\s*([A-Z, ]+)/i);
          if (mTeams)
            contendingTeams = mTeams[1]
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);

          const tradedOn = title.match(
            /traded away on\s+([A-Za-z]+\s+\d{1,2},\s+\d{4})/i
          )?.[1];

          draftPicks.push({
            year,
            round,
            status,
            pickNumber,
            detailUrl,
            title: title || undefined,
            contendingTeams,
            tradedOn,
          });
        }
      });
    }

    if (ENRICH_DRAFT && draftPicks.length) {
      const picksWithUrl = draftPicks.filter((p) => p.detailUrl);
      const work = [...picksWithUrl];
      const workers = 3; // small parallelism
      const runner = async () => {
        while (work.length) {
          const p = work.shift()!;
          try {
            const extra = await enrichDraftPickFromDetail(p.detailUrl!);
            Object.assign(p, extra);
          } catch {
            // ignore per-pick failure
          }
        }
      };
      await Promise.all(new Array(workers).fill(0).map(runner));
    }
  } else {
    console.log(
      'ℹ️ Skipping SalarySwish draft picks (use RealGM scraper output)'
    );
  }

  const capHoldSum = capHolds.reduce(
    (acc, item) => acc + (item.season === season ? item.capHoldAmount ?? 0 : 0),
    0
  );
  if (!Number.isFinite(totalsBox.capHoldsTotal) && hasCurrentCapHoldColumn) {
    totalsBox.capHoldsTotal = capHoldSum;
  }
  if (
    !Number.isFinite(totalsBox.totalSalary) &&
    Number.isFinite(totalsBox.activeSalary) &&
    Number.isFinite(totalsBox.capHoldsTotal) &&
    Number.isFinite(totalsBox.deadCapTotal)
  ) {
    const active = Number(totalsBox.activeSalary) || 0;
    const holds = Number(totalsBox.capHoldsTotal) || 0;
    const dead = Number(totalsBox.deadCapTotal) || 0;
    const totalEstimate = active + holds + dead;
    if (totalEstimate > 0) totalsBox.totalSalary = totalEstimate;
  }

  // Cross-check: the per-player dead cap rows we parsed for the current season
  // should sum to the page's "DEAD CAP HIT" summary number. A mismatch means we
  // missed a row (or a group table) and the Architect totals will be off.
  if (
    Number.isFinite(totalsBox.deadCapTotal) &&
    (totalsBox.deadCapTotal as number) > 0
  ) {
    const parsedCurrentSeasonDead = deadCap.reduce((sum, item) => {
      const match = item.amountByYear.find((y) => y.season === season);
      return sum + (match?.amount ?? 0);
    }, 0);
    const expected = Number(totalsBox.deadCapTotal) || 0;
    if (Math.abs(parsedCurrentSeasonDead - expected) > 1) {
      console.warn(
        `⚠️ Dead cap mismatch for ${teamCode}: parsed line items sum to $${parsedCurrentSeasonDead.toLocaleString()} but page DEAD CAP HIT is $${expected.toLocaleString()}`
      );
    }
  }

  // --- Current roster groups, including disabled and training-camp contracts ---
  const roster: Array<{
    playerId?: string;
    displayName?: string;
    sourceUrl?: string;
    charge?: { capHit?: number; guaranteed?: number; salary?: number; twoWay: boolean };
  }> = [];
  {
    const rosterTables = $('table.sw_teamProfileRosterSection__table');
    const includeGroup = (header: string) => {
      const label = header.split('(')[0]?.trim().toLowerCase();
      if (!label) return false;
      if (label.includes('hold')) return false;
      if (
        label === 'standard roster' ||
        label.includes('inactive') ||
        label.includes('active') ||
        label.includes('two-way') ||
        label.includes('two way') ||
        label.includes('injured') ||
        label.includes('disabled') ||
        label.includes('training camp') ||
        label.includes('exhibit 10') ||
        label.includes('minors') ||
        label.includes('g-league') ||
        label.includes('gleague')
      )
        return true;
      return false;
    };
    const seen = new Set<string>();
    if (rosterTables.length) {
      rosterTables.each((_, table) => {
        const $table = $(table);
        const headerText = norm($table.find('thead th').first().text());
        if (!includeGroup(headerText)) return;
        $table.find('tbody tr').each((__, tr) => {
          const anchor = $(tr).find('a[href^="/players/"]').first();
          const name = norm(anchor.text());
          const href = (anchor.attr('href') || '').trim();
          if (!name || !href) return;
          const key = href || name.toLowerCase();
          if (seen.has(key)) return;
          seen.add(key);
          const column = $table.find('thead th').toArray().findIndex((th) => norm($(th).text()) === season);
          const cell = $(tr).children('td').eq(column);
          roster.push({
            ...(context.collectCharges && column >= 0 ? {
              charge: {
                capHit: moneyNum(cell.find('.cap_hit').text()),
                guaranteed: moneyNum(cell.find('.guaranteed').text()),
                salary: moneyNum(cell.find('.base_salary').text()),
                twoWay: /^two[- ]way/i.test(headerText),
              },
            } : {}),
            playerId: undefined,
            displayName: name,
            sourceUrl: absoluteUrl(href),
          });
        });
      });
    }
    if (!roster.length) {
      // Fallback to legacy Season Display parsing if modern tables fail
      const h5 = findHeading($, 'h5', 'Season Display');
      if (h5) {
        const block = (() => {
          const out: Element[] = [];
          let cur = h5.next();
          while (cur.length) {
            const node = cur.get(0);
            const tag = node && 'name' in node ? (node as Element).name?.toLowerCase?.() : undefined;
            if (tag === 'h3') break;
            if (node) out.push(node as Element);
            cur = cur.next();
          }
          return $(out);
        })();
        block.find('a[href^="/players/"]').each((_, a) => {
          const href = ($(a).attr('href') || '').trim();
          if (!href) return;
          const key = href;
          if (seen.has(key)) return;
          seen.add(key);
          roster.push({
            playerId: undefined,
            displayName: norm($(a).text()),
            sourceUrl: absoluteUrl(href),
          });
        });
      }
    }
  }

  // --- Final Team JSON (team-only) ---
  const teamDoc = {
    teamCode,
    teamName,
    season,

    roster, // player refs; IDs resolved later by your mapper
    deadCap, // per-player, multi-year dead money parsed from the DEAD CAP table
    capHolds, // parsed above (may be [])
    exceptions: {
      mle: mle || undefined,
      taxpayerMle: taxpayerMle || undefined,
      room: room || undefined,
      bae: bae || undefined,
      dpe: undefined,
      tpe,
    },
    draftPicks, // populated from draft table (+ optional enrich)

    totals: {
      // Core salary totals
      totalSalary: totalsBox.totalSalary,
      activeSalary: totalsBox.activeSalary,
      deadCapTotal: totalsBox.deadCapTotal || 0,
      capHoldsTotal: totalsBox.capHoldsTotal,
      guaranteedSalary: totalsBox.guaranteedSalary,

      // Roster counts
      rosterCount: totalsBox.rosterCount,
      twoWayCount: totalsBox.twoWayCount,

      // Cap space calculations
      salaryCap: totalsBox.salaryCap,
      capSpace: totalsBox.capSpace,

      // Luxury tax
      luxuryTaxLine: totalsBox.luxuryTaxLine,
      taxSpace: totalsBox.luxuryTaxRoom,

      // Aprons
      firstApronLine: totalsBox.firstApronLine,
      firstApronRoom: totalsBox.firstApronRoom,
      firstApronTriggered:
        totalsBox.firstApronRoom != null && totalsBox.firstApronRoom < 0,

      secondApronLine: totalsBox.secondApronLine,
      secondApronRoom: totalsBox.secondApronRoom,
      secondApronTriggered:
        totalsBox.secondApronRoom != null && totalsBox.secondApronRoom < 0,

      // Hard cap
      capHit: totalsBox.capHit,
      hardCapLevel: totalsBox.hardCapLevel || 'none',
      hardCapDetail: totalsBox.hardCapDetail,

      // Additional details
      incompleteRosterCharges: totalsBox.incompleteRosterCharges,
      likelyIncentives: totalsBox.likelyIncentives,
      unlikelyIncentives: totalsBox.unlikelyIncentives,
    },

    source: {
      provider: 'SalarySwish',
      teamPageUrl: TEAM_URL,
      scrapedAt: context.capturedAt,
    },
    lastUpdated: context.asOf,
    version: '1.0',
  };

  return teamDoc;
}

if (decodeURIComponent(import.meta.url) === `file://${process.argv[1]}`) {
  const season = process.env.SEASON || '';
  const asOf = process.env.MAINTENANCE_AS_OF || '';
  if (!season || !asOf || !process.env.TEAM_HTML_PATH || !process.env.TEAM_CODE || !process.env.TEAM_URL) {
    throw new Error('Use maintenance:collect with explicit season/as-of/inventory; offline parsing requires TEAM_HTML_PATH, TEAM_CODE, TEAM_URL, SEASON and MAINTENANCE_AS_OF');
  }
  const parsed = await parseTeamHtml(await fs.readFile(process.env.TEAM_HTML_PATH, 'utf8'), { url: process.env.TEAM_URL, team: process.env.TEAM_CODE, season, asOf });
  const out = process.env.TEAM_OUTPUT_PATH;
  if (!out) throw new Error('Explicit private TEAM_OUTPUT_PATH required');
  await fs.mkdir(path.dirname(out), { recursive: true, mode: 0o700 });
  await fs.writeFile(out, JSON.stringify(parsed, null, 2), { mode: 0o600, flag: 'wx' });
}
