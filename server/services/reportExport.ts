import { DELIVERY_UNITS, fieldMeasured } from './metricCoverage.js';
import type { Brand, DeliveryUnit, DailyMetricPoint, ReportArchiveDailyRow, ReportArchiveItem } from '../types.js';
import { SECTION_BRAND_KPIS, SECTION_CAMPAIGN_SPEND, SECTION_DAILY, isPaidLayout } from './reportSections.js';

// Windows-1252 (PDF WinAnsiEncoding) mapping for Unicode code points outside 0x0020-0x007E / 0x00A0-0x00FF
const WINANSI_EXTRA: Record<number, number> = {
  0x20ac: 0x80, // Euro sign
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f
};

function sanitizeControlChars(input: string): string {
  return String(input ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .slice(0, 120);
}

function charToWinAnsiByte(code: number): number | null {
  if (code >= 0x20 && code <= 0x7e) return code;
  if (code >= 0xa0 && code <= 0xff) return code;
  return WINANSI_EXTRA[code] ?? null;
}

function canEncodeWinAnsi(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    if (charToWinAnsiByte(input.charCodeAt(i)) === null) {
      return false;
    }
  }
  return true;
}

function encodeWinAnsiLiteral(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const byte = charToWinAnsiByte(input.charCodeAt(i));
    if (byte === null) {
      out += ' ';
      continue;
    }
    if (byte === 0x5c) out += '\\\\';
    else if (byte === 0x28) out += '\\(';
    else if (byte === 0x29) out += '\\)';
    else if (byte >= 0x20 && byte <= 0x7e) out += String.fromCharCode(byte);
    else out += `\\${byte.toString(8).padStart(3, '0')}`;
  }
  return `(${out})`;
}

function encodeUtf16BeHex(input: string, includeBom = false): string {
  let hex = includeBom ? 'FEFF' : '';
  for (let i = 0; i < input.length; i += 1) {
    hex += input.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  }
  return `<${hex}>`;
}

function hasHangul(input: string): boolean {
  return /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/.test(input);
}

function buildToUnicodeCMap(codeUnits: Set<number>): string {
  const sorted = Array.from(codeUnits).sort((a, b) => a - b);
  const sections: string[] = [];
  for (let i = 0; i < sorted.length; i += 100) {
    const chunk = sorted.slice(i, i + 100);
    const mappings = chunk
      .map((cu) => {
        const hex = cu.toString(16).toUpperCase().padStart(4, '0');
        return `<${hex}> <${hex}>`;
      })
      .join('\n');
    sections.push(`${chunk.length} beginbfchar\n${mappings}\nendbfchar`);
  }
  return [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    ...sections,
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end'
  ].join('\n');
}

/** Number of rows in the first-page preview. The archive keeps every day. */
export const REPORT_DAILY_ROW_LIMIT = 12;

/**
 * Freezes the daily rows a report renders, from the same calculation as its headline figures, so
 * the archived document can never combine two database states.
 */
export function snapshotReportDailyRows(series: DailyMetricPoint[]): ReportArchiveDailyRow[] {
  return series.map((pt) => ({
    date: pt.date,
    impressions: fieldMeasured(pt, 'impressions') ? pt.impressions : null,
    reach: fieldMeasured(pt, 'reach') ? pt.reach : null,
    followers: pt.followersObserved === false ? null : pt.followers,
    clicks: fieldMeasured(pt, 'clicks') ? pt.clicks : null
  }));
}

export function buildReportPdfBytes(params: {
  report: ReportArchiveItem;
  brand?: Brand;
}): Uint8Array {
  const { report, brand } = params;
  const unit = report.summaryMetrics.deliveryUnit ?? 'impressions';
  const label = unit === 'views' ? 'Views' : unit === 'pageviews' ? 'Pageviews' : 'Impressions';
  const additional = Object.entries(report.summaryMetrics.deliveryTotals ?? {})
    .filter(([key, total]) => key !== unit && total !== null)
    .map(([key, total]) => `${key}: ${total!.toLocaleString('en-US')}`);
  const headerBrand =
    brand?.whiteLabel.enabled && brand.whiteLabel.logoText
      ? brand.whiteLabel.logoText
      : 'Voution Analytics';
  const footerNote =
    brand?.whiteLabel.enabled && brand.whiteLabel.footerNote
      ? brand.whiteLabel.footerNote
      : 'Generated live on voution.com';

  const usedUnicodeUnits = new Set<number>();
  let usesCjkFont = false;
  let usesKoreanFont = false;

  const drawTextLine = (opts: {
    font: 'F1' | 'F2';
    size: number;
    x: number;
    y: number;
    text: string;
  }): string => {
    const clean = sanitizeControlChars(opts.text);
    if (canEncodeWinAnsi(clean)) {
      return `BT /${opts.font} ${opts.size} Tf ${opts.x} ${opts.y} Td ${encodeWinAnsiLiteral(clean)} Tj ET`;
    }
    for (let i = 0; i < clean.length; i += 1) {
      usedUnicodeUnits.add(clean.charCodeAt(i));
    }
    const useKr = hasHangul(clean);
    if (useKr) usesKoreanFont = true;
    else usesCjkFont = true;
    const cidFont = useKr ? 'F4' : 'F3';
    const utf16Hex = encodeUtf16BeHex(clean, false);
    const actualTextHex = encodeUtf16BeHex(clean, true);
    return `/Span << /ActualText ${actualTextHex} >> BDC BT /${cidFont} ${opts.size} Tf ${opts.x} ${opts.y} Td ${utf16Hex} Tj ET EMC`;
  };

  const lines: string[] = [];

  // Warm paper top banner (#fbe1d1 -> 0.984 0.882 0.820)
  lines.push('0.984 0.882 0.820 rg');
  lines.push('48 696 516 56 re f');

  // Sienna header text (#541d0c -> 0.329 0.114 0.047)
  lines.push('0.329 0.114 0.047 rg');
  lines.push(drawTextLine({ font: 'F2', size: 18, x: 64, y: 724, text: headerBrand }));
  lines.push(
    drawTextLine({
      font: 'F1',
      size: 10,
      x: 64,
      y: 708,
      text: `Format: ${report.format}  |  Window: ${report.dateFrom} to ${report.dateTo}`
    })
  );

  // Ink black report title
  lines.push('0.094 0.086 0.082 rg');
  lines.push(drawTextLine({ font: 'F2', size: 15, x: 48, y: 664, text: report.title }));

  lines.push('0.353 0.333 0.314 rg');
  lines.push(
    drawTextLine({
      font: 'F1',
      size: 10,
      x: 48,
      y: 646,
      text: `Brand: ${brand?.name || 'Workspace'}  |  Generated: ${report.createdAt.slice(0, 19).replace('T', ' ')} UTC`
    })
  );

  // Divider line
  lines.push('0.898 0.875 0.839 RG 1 w');
  lines.push('48 634 m 564 634 l S');

  // A report whose template resolves to paid sections is laid out from those sections (frozen at
  // generation). The brand KPI box and the brand daily table are not drawn under a paid template:
  // they mix organic channels into a campaign review.
  const sections = report.sections;
  if (report.templateId==='reconciliation') {
    lines.push(drawTextLine({font:'F2',size:14,x:48,y:600,text:'Provider comparison'}));
    lines.push(drawTextLine({font:'F1',size:10,x:48,y:574,text:'See the dated comparison and reasons on the following pages.'}));
    if(report.originalReportId)lines.push(drawTextLine({font:'F1',size:10,x:48,y:550,text:'Original report '+report.originalReportId}));
  } else if (isPaidLayout(sections)) {
    let y = 612;
    const text = (font: 'F1' | 'F2', size: number, x: number, value: string) =>
      lines.push(drawTextLine({ font, size, x, y, text: value }));
    const wrap = (value: string, width = 108): string[] => {
      const out: string[] = [];
      let line = '';
      for (const word of value.split(/\s+/)) {
        if (line && `${line} ${word}`.length > width) {
          out.push(line);
          line = word;
        } else {
          line = line ? `${line} ${word}` : word;
        }
      }
      if (line) out.push(line);
      return out;
    };
    const note = (value: string) => {
      lines.push('0.353 0.333 0.314 rg');
      for (const part of wrap(value)) {
        if (y < 90) return;
        text('F1', 8, 64, part);
        y -= 11;
      }
    };
    for (const section of sections ?? []) {
      if (section.status !== 'included' || y < 110) continue;
      lines.push('0.094 0.086 0.082 rg');
      const heading =
        section.name === SECTION_CAMPAIGN_SPEND && section.window
          ? `${section.name}  |  campaigns measured ${section.window.since} to ${section.window.until}`
          : section.name;
      text('F2', 12, 48, heading);
      y -= 8;
      lines.push('0.898 0.875 0.839 RG 0.8 w');
      lines.push(`48 ${y} m 564 ${y} l S`);
      y -= 16;
      const rows =
        section.name === SECTION_BRAND_KPIS
          ? [
              { label: `Total ${label}`, value: report.summaryMetrics.impressions?.toLocaleString('en-US') ?? 'n/a' },
              { label: 'Daily Reach (summed, all channels)', value: report.summaryMetrics.reach?.toLocaleString('en-US') ?? 'n/a' },
              ...additional.map((item) => ({ label: 'Other delivery', value: item })),
              { label: 'Published Posts', value: report.summaryMetrics.postsPublished.toLocaleString('en-US') }
            ]
          : section.name === SECTION_DAILY
            ? (report.dailyRows ?? []).slice(-REPORT_DAILY_ROW_LIMIT).map((pt) => ({
                label: pt.date,
                value: `${pt.impressions ?? 'n/a'} ${unit}, ${pt.reach ?? 'n/a'} reach, ${pt.clicks ?? 'n/a'} clicks`
              }))
            : section.rows;
      for (const row of rows) {
        if (y < 100) break;
        lines.push('0.353 0.333 0.314 rg');
        text('F1', 10, 64, row.label);
        lines.push('0.094 0.086 0.082 rg');
        text('F2', 10, 300, row.value);
        y -= 16;
      }
      if (section.reason) note(section.reason);
      y -= 12;
    }
    const missing = (sections ?? []).filter((s) => s.status !== 'included');
    if (missing.length > 0 && y >= 100) {
      lines.push('0.094 0.086 0.082 rg');
      text('F2', 11, 48, 'Not included in this report');
      y -= 16;
      for (const section of missing) note(`${section.name}: ${section.reason ?? 'not available'}`);
    }
  } else {
    // Executive KPI Table Box
    lines.push('0.953 0.933 0.906 rg');
    lines.push('48 524 516 96 re f');
    lines.push('0.094 0.086 0.082 rg');
    lines.push(drawTextLine({ font: 'F2', size: 12, x: 64, y: 598, text: 'Executive Performance Summary' }));

    const kpis: Array<[string, string]> = [
      [`Total ${label}`, report.summaryMetrics.impressions?.toLocaleString('en-US') ?? 'n/a'],
      ['Daily Reach (summed)', report.summaryMetrics.reach?.toLocaleString('en-US') ?? 'n/a'],
      [
        'Audience Net Change',
        report.summaryMetrics.followersDelta === null
          ? 'n/a (no opening balance)'
          : `${report.summaryMetrics.followersDelta >= 0 ? '+' : ''}${report.summaryMetrics.followersDelta.toLocaleString('en-US')}`
      ],
      ['Published Posts', report.summaryMetrics.postsPublished.toLocaleString('en-US')]
    ];

    kpis.forEach(([label, val], idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = col === 0 ? 64 : 320;
      const y = row === 0 ? 572 : 538;
      lines.push('0.353 0.333 0.314 rg');
      lines.push(drawTextLine({ font: 'F1', size: 10, x, y: y + 12, text: label }));
      lines.push('0.094 0.086 0.082 rg');
      lines.push(drawTextLine({ font: 'F2', size: 13, x, y: y - 4, text: val }));
    });

    if (additional.length) {
      lines.push(drawTextLine({ font: 'F1', size: 8, x: 270, y: 598, text: additional.join('   |   ') }));
    }

    // What "Published Posts" counts: one planner post can have several channel deliveries, and posts
    // published directly on a connected channel are known from the imported post list only.
    const pub = report.publications;
    if (pub) {
      const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
      lines.push('0.353 0.333 0.314 rg');
      lines.push(
        drawTextLine({
          font: 'F1',
          size: 8,
          x: 64,
          y: 516,
          text:
            `Published posts = ${plural(pub.plannerPosts, 'planner post', 'planner posts')} ` +
            `(${plural(pub.plannerDeliveries, 'channel delivery', 'channel deliveries')}, trash included) + ` +
            `${pub.importedPosts.toLocaleString('en-US')} published directly on connected channels.`
        })
      );
      if (pub.incompleteChannels.length > 0) {
        lines.push(
          drawTextLine({
            font: 'F1',
            size: 8,
            x: 64,
            y: 506,
            text:
              'Posts published outside the planner may be missing: the imported post list of ' +
              `${pub.incompleteChannels.map((c) => (c.coveredFrom ? `${c.network} starts ${c.coveredFrom}` : `${c.network} is not read yet`)).join(', ')}.`
          })
        );
      }
    }

    // Daily trend section
    // Only the rows archived at generation time are rendered. A report archived without them has no
    // breakdown that can be verified against its stored headline, so none is drawn from live data.
    const archivedRows = Array.isArray(report.dailyRows) ? report.dailyRows : null;
    const series = (archivedRows ?? []).slice(-REPORT_DAILY_ROW_LIMIT);
    lines.push('0.094 0.086 0.082 rg');
    lines.push(drawTextLine({ font: 'F2', size: 12, x: 48, y: 492, text: archivedRows && archivedRows.length>REPORT_DAILY_ROW_LIMIT ? (sections?.some(s=>s.name===SECTION_DAILY) && report.calculationVersion ? 'Daily excerpt (last 12 days). Full interval follows.' : 'Daily excerpt (last 12 days)') : 'Recent Daily Telemetry Breakdown' }));
    lines.push('0.898 0.875 0.839 RG 0.8 w');
    lines.push('48 484 m 564 484 l S');

    if (archivedRows === null) {
      lines.push('0.353 0.333 0.314 rg');
      lines.push(
        drawTextLine({
          font: 'F1',
          size: 10,
          x: 48,
          y: 464,
          text: 'Daily breakdown was not archived with this report. Generate a new report to include it.'
        })
      );
    } else if (series.length === 0) {
      lines.push('0.353 0.333 0.314 rg');
      lines.push(
        drawTextLine({
          font: 'F1',
          size: 10,
          x: 48,
          y: 464,
          text: 'No daily telemetry snapshots recorded in this period yet.'
        })
      );
    } else {
      lines.push('0.353 0.333 0.314 rg');
      lines.push(
        `BT /F2 9 Tf 48 468 Td (Date) Tj 120 0 Td (${label}) Tj 110 0 Td (Reach) Tj 100 0 Td (Followers) Tj 100 0 Td (Clicks) Tj ET`
      );
      let y = 450;
      for (const pt of series) {
        lines.push('0.094 0.086 0.082 rg');
        lines.push(
          `BT /F1 9 Tf 48 ${y} Td ${encodeWinAnsiLiteral(sanitizeControlChars(pt.date))} Tj 120 0 Td ${encodeWinAnsiLiteral(String(pt.impressions ?? 'n/a'))} Tj 110 0 Td ${encodeWinAnsiLiteral(String(pt.reach ?? 'n/a'))} Tj 100 0 Td ${encodeWinAnsiLiteral(pt.followers === null ? 'n/a' : String(pt.followers))} Tj 100 0 Td ${encodeWinAnsiLiteral(String(pt.clicks ?? 'n/a'))} Tj ET`
        );
        y -= 18;
      }
    }
    // Sections the template names but this document does not contain are stated, not implied.
    const missing = (sections ?? []).filter((s) => s.status !== 'included');
    if (missing.length > 0) {
      lines.push('0.353 0.333 0.314 rg');
      lines.push(
        drawTextLine({
          font: 'F1',
          size: 8,
          x: 48,
          y: 80,
          text: `Not included in this report: ${missing.map((s) => s.name).join(', ')}.`
        })
      );
    }
  }

  // Footer
  lines.push('0.898 0.875 0.839 RG 0.8 w');
  lines.push('48 68 m 564 68 l S');
  lines.push('0.353 0.333 0.314 rg');
  lines.push(drawTextLine({ font: 'F1', size: 9, x: 48, y: 50, text: footerNote }));
  lines.push(drawTextLine({ font: 'F1', size: 9, x: 460, y: 50, text: `Report ID: ${report.id}` }));

  // Prepare all page streams before the fonts so the Unicode map covers every appendix.
  const appendices:string[]=[];
  const append=(title:string, rows:string[])=>{
    let page:string[]=[];
    let y=0;
    const finish=()=>{if(page.length)appendices.push(page.join('\n')+'\n');};
    for(const row of rows){
      const parts=row.replace(/[\r\n\t]/g,' ').match(/.{1,76}/gu) ?? [''];
      for (const part of parts){
        if(y<58){
          finish();
          page=[drawTextLine({font:'F2',size:14,x:44,y:740,text:title}),
            drawTextLine({font:'F1',size:9,x:44,y:716,text:report.dateFrom+' to '+report.dateTo+'  |  Calculation '+report.calculationVersion+'  |  Page '+(appendices.length+2)})];
          y=680;
        }
        page.push(drawTextLine({font:'F1',size:8,x:44,y,text:part}));
        y-=13;
      }
      y-=5;
    }
    finish();
  };
  if(report.calculationVersion){
    if((report.dailyRows?.length??0)>REPORT_DAILY_ROW_LIMIT && sections?.some(s=>s.name===SECTION_DAILY)){
      append('Full daily interval',report.dailyRows!.map(r=>
        `${r.date} | ${unit} ${r.impressions??'n/a'} | reach ${r.reach??'n/a'} | followers ${r.followers??'n/a'} | clicks ${r.clicks??'n/a'}`));
    }
    for(const section of sections??[]){
      if(section.status!=='included'||!section.rows.length)continue;
      append(section.name,[...(section.reason?[section.reason]:[]),...section.rows.map(row=>row.label+' | '+row.value)]);
    }
  }
  const streamContent = lines.join('\n') + '\n';
  const enc = new TextEncoder();
  const streamByteLen = enc.encode(streamContent).byteLength;

  // Build PDF object table dynamically so Type0 CJK/Unicode CIDFonts + ToUnicode CMap
  // are embedded cleanly whenever international characters appear.
  const objects: string[] = [];
  const addObj = (body: string): number => {
    const id = objects.length + 1;
    objects.push(`${id} 0 obj\n${body}\nendobj\n`);
    return id;
  };

  // Reserve slots 1 (Catalog), 2 (Pages), 3 (Page)
  objects.push('');
  objects.push('');
  objects.push('');

  const f1Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const fontResourceEntries = [`/F1 ${f1Id} 0 R`, `/F2 ${f2Id} 0 R`];

  let toUnicodeId: number | null = null;
  if ((usesCjkFont || usesKoreanFont) && usedUnicodeUnits.size > 0) {
    const cmapContent = buildToUnicodeCMap(usedUnicodeUnits);
    const cmapLen = enc.encode(cmapContent).byteLength;
    toUnicodeId = addObj(`<< /Length ${cmapLen} >>\nstream\n${cmapContent}\nendstream`);
  }

  if (usesCjkFont) {
    const fdId = addObj(
      '<< /Type /FontDescriptor /FontName /HeiseiKakuGo-W5 /Flags 4 /FontBBox [-123 -257 1001 910] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>'
    );
    const cidId = addObj(
      `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor ${fdId} 0 R /DW 1000 /W [ 1 95 500 ] >>`
    );
    const f3Id = addObj(
      `<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5 /Encoding /UniJIS-UTF16-H /DescendantFonts [ ${cidId} 0 R ]${toUnicodeId ? ` /ToUnicode ${toUnicodeId} 0 R` : ''} >>`
    );
    fontResourceEntries.push(`/F3 ${f3Id} 0 R`);
  }

  if (usesKoreanFont) {
    const fdKrId = addObj(
      '<< /Type /FontDescriptor /FontName /HYGoThic-Medium /Flags 4 /FontBBox [-6 -145 1003 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>'
    );
    const cidKrId = addObj(
      `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYGoThic-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /FontDescriptor ${fdKrId} 0 R /DW 1000 /W [ 1 95 500 ] >>`
    );
    const f4Id = addObj(
      `<< /Type /Font /Subtype /Type0 /BaseFont /HYGoThic-Medium /Encoding /UniKS-UTF16-H /DescendantFonts [ ${cidKrId} 0 R ]${toUnicodeId ? ` /ToUnicode ${toUnicodeId} 0 R` : ''} >>`
    );
    fontResourceEntries.push(`/F4 ${f4Id} 0 R`);
  }

  const contentId = addObj(`<< /Length ${streamByteLen} >>\nstream\n${streamContent}endstream`);
  const infoTitle = encodeUtf16BeHex(sanitizeControlChars(report.title), true);
  const infoAuthor = encodeUtf16BeHex(sanitizeControlChars(headerBrand), true);
  const infoId = addObj(`<< /Title ${infoTitle} /Author ${infoAuthor} /Creator (Voution) >>`);

  objects[0] = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  const pageRefs=['3 0 R'];
  for(const stream of appendices){
    const data=addObj(`<< /Length ${enc.encode(stream).byteLength} >>\nstream\n${stream}endstream`);
    const page=addObj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << ${fontResourceEntries.join(' ')} >> >> /Contents ${data} 0 R >>`);
    pageRefs.push(page+' 0 R');
  }
  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pageRefs.length} >>\nendobj\n`;
  objects[2] = `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << ${fontResourceEntries.join(' ')} >> >> /Contents ${contentId} 0 R >>\nendobj\n`;

  const chunks: string[] = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'];
  const offsets: number[] = [0];
  let byteOffset = enc.encode(chunks[0]).byteLength;

  for (const obj of objects) {
    offsets.push(byteOffset);
    chunks.push(obj);
    byteOffset += enc.encode(obj).byteLength;
  }

  const xrefOffset = byteOffset;
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i += 1) {
    chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return enc.encode(chunks.join(''));
}

function escapeCsvCell(val: string | number): string {
  const s = String(val);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildMetricsCsv(params: {
  definitions?:string;
  brandName: string;
  network: string;
  series: DailyMetricPoint[];
  /** Single-network exports: one block of rows per provider account, so accounts are never merged. */
  accounts?: Array<{ accountId: string; handle: string | null; ambiguous: boolean; series: DailyMetricPoint[] }>;
  /** Timezone the `date` column follows (brand timezone, or the provider's for provider-day channels). */
  dayTimeZone?: string;
  deliveryUnit?: DeliveryUnit;
}): string {
  const unit = params.deliveryUnit ?? 'impressions';
  const extra = DELIVERY_UNITS.filter((key) => key !== unit && params.series.some((pt) => pt.deliveries?.[key] != null));
  const rows = [
    ['date', 'brand', 'channel', unit, 'reach', 'followers', 'interactions', 'clicks', 'account', 'followers_as_of', 'web_visitors', 'date_timezone', 'web_source', ...extra,...(params.definitions?['metric_definitions']:[])].join(',')
  ];
  const blocks: Array<{ account: string; series: DailyMetricPoint[] }> = params.accounts
    ? params.accounts.map((a) => ({
        account: a.ambiguous ? 'unattributed (before account tracking)' : a.handle || a.accountId,
        series: a.series
      }))
    : [{ account: params.network === 'brandSummary' ? 'all accounts' : '', series: params.series }];
  const lines: Array<{ date: string; account: string; pt: DailyMetricPoint }> = [];
  for (const block of blocks) {
    for (const pt of block.series) lines.push({ date: pt.date, account: block.account, pt });
  }
  if (params.accounts) {
    // An account row can already represent a day with no usable fields.
    const represented = new Set(lines.map(({ date }) => date));
    for (const pt of params.series) {
      if (pt.measured === false && !represented.has(pt.date)) lines.push({ date: pt.date, account: '', pt });
    }
  }
  lines.sort((a, b) => a.date.localeCompare(b.date) || a.account.localeCompare(b.account));
  for (const { account, pt } of lines) {
    // A day without any stored observation is exported with empty metric cells, never zeros.
    rows.push(
      [
        escapeCsvCell(pt.date),
        escapeCsvCell(params.brandName),
        escapeCsvCell(params.network),
        fieldMeasured(pt, 'impressions') ? pt.impressions : '',
        fieldMeasured(pt, 'reach') ? pt.reach : '',
        // An unknown audience is an empty cell, never a zero.
        pt.followersObserved === false ? '' : pt.followers,
        fieldMeasured(pt, 'interactions') ? pt.interactions : '',
        fieldMeasured(pt, 'clicks') ? pt.clicks : '',
        escapeCsvCell(account),
        escapeCsvCell(pt.followersAsOf ?? ''),
        typeof pt.visitors === 'number' ? pt.visitors : '',
        escapeCsvCell(params.dayTimeZone ?? ''),
        // raw | finalized | partial | legacy_snapshot; visitors are blank where identities are not retained.
        escapeCsvCell(pt.webSource ?? ''),
        ...extra.map((key) => pt.deliveries?.[key] ?? ''),
        ...(params.definitions?[escapeCsvCell(rows.length===1?params.definitions:'')]:[])
      ].join(',')
    );
  }
  return rows.join('\r\n') + '\r\n';
}
