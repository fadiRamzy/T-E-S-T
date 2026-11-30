import type { AnnualNote, AttendanceRecord, DailyMinute, Employee, EmployeeNote, FieldVisit, Leave, LeavePermissionRecord, MonthlyEvaluation, Observation, VisitTiming } from '../../db/schema';
import { EMPLOYEE_STATUS_LABELS, INSPECTION_RESULT_LABELS, MINUTE_RESULT_LABELS, MINUTE_STATUS_LABELS, OBSERVATION_STATUS_LABELS, SEVERITY_LABELS } from '../../db/schema';
import { attendanceDelayMinutes, earlyDepartureMinutes } from '../attendance';
import { minuteTiming } from '../calc';
import { fmtDurationWords, fmtNumber, fmtTime } from '../format';
import type { PdfFontSource, PdfImageSource } from './writer';
import { PdfDocument, type PdfPage } from './writer';
import { wrapText } from './shape';
import { HEADER_IMAGE } from './headerImage';

export interface CompleteEmployeeData {
  employee: Employee;
  employeeNotes?: EmployeeNote[];
  visits: VisitTiming[];
  minutes: DailyMinute[];
  legacyLeaves: Leave[];
  leavePermissions: LeavePermissionRecord[];
  attendance: AttendanceRecord[];
  fieldVisits: FieldVisit[];
  evaluations: MonthlyEvaluation[];
  annualNotes: AnnualNote[];
  observations: Observation[];
}


/**
 * تصميم ملف الموظف مطابق لقالب Word المرجعي:
 * زخرفة الترويسة (شعار كاش) · عناوين مرقّمة بلون كحلي · جداول برأس كحلي #1F3A5F وحدود #C5CFD9 ·
 * صندوق الملاحظات الرمادي #F2F2F2 بنقاط سهمية · تذييل بخط علوي رفيع.
 */
type Column = { label: string; width: number; value: string; align?: 'center' | 'right'; bold?: boolean; color?: string };
type Lane = { x: number; width: number; columns: Column[]; rows: Record<string, string>[]; caption?: string };
type TableOptions = { bodySize: number; headerSize: number; bodyBold: boolean; lineH: number; minRow: number };

const PAGE_W = 595.28; // A4 portrait, points
const PAGE_H = 841.89;
const LEFT = 10; // هوامش القالب: يمين ≈ 10.3pt · يسار 9pt
const RIGHT = PAGE_W - 12.3;
const CONTENT_W = RIGHT - LEFT;
const CONTINUED_TOP = 40;
const CONTENT_BOTTOM = PAGE_H - 57; // هامش سفلي 1134 twips في القالب
const FOOTER_RULE_TOP = PAGE_H - 41.5;
const TITLE_RIGHT = RIGHT - 12.7; // مسافات البداية قبل العنوان في القالب
const HEADING_H = 20;
const CELL_PAD_X = 4;
const CELL_PAD_Y = 2.5;
const IMAGE = { x: -18.25, top: 0, width: 224.95, height: 271.2 }; // موضع الزخرفة في القالب
const C = {
  navy: '0.1216 0.2275 0.3725', // #1F3A5F
  border: '0.7725 0.8118 0.8510', // #C5CFD9
  notesFill: '0.9490 0.9490 0.9490', // #F2F2F2
  accent: '0.5020 0.2039 0.0510', // #80340D
  white: '1 1 1',
  black: '0 0 0',
  footerText: '0.3725 0.4196 0.4784', // #5F6B7A
  footerRule: '0.7882 0.8392 0.8863', // #C9D6E2
};
/* أحجام خطوط الجداول والملاحظات مطابقة للقالب: بيانات الموظف 10pt · الملاحظات وباقي الأقسام 9pt */
const IDENTITY: TableOptions = { bodySize: 10, headerSize: 10, bodyBold: true, lineH: 13, minRow: 21 };
const DENSE: TableOptions = { bodySize: 10, headerSize: 10, bodyBold: false, lineH: 12.8, minRow: 20 };

const val = (value: unknown): string => value === null || value === undefined ? '' : String(value).trim();
const d = (value?: string | null) => value ? value.slice(0,10) : '';
const t = (value?: string | null) => value ? fmtTime(value) : '';
const mins = (value: number | null) => value === null ? '' : fmtDurationWords(value);
const recordDate = (start?: string, end?: string) => start ? `${d(start)}${end && end !== start ? ` – ${d(end)}` : ''}` : '';
const pair = (label: string, value: unknown) => val(value) ? `${label}: ${val(value)}` : '';
const notEmpty = (record: Record<string, string>) => Object.values(record).some(Boolean);

function employeeTables(input: CompleteEmployeeData) {
  const employeeId = input.employee.id;
  const visits = [
    ...input.visits.filter(x => x.employeeId === employeeId).map(x => ({ sortDate: val(x.visitDate), date: d(x.visitDate), branch: val(x.branch), customer: val(x.clientName) })),
  ].filter(notEmpty).sort((a,b) => a.sortDate.localeCompare(b.sortDate)).map(({date,branch,customer})=>({date,branch,customer}));

  const minutes = input.minutes.filter(x => x.employeeId === employeeId).sort((a,b) => (a.date ?? '').localeCompare(b.date ?? '')).map(row => {
    const timing = minuteTiming(row);
    const request = val(row.fileRequestTime);
    const received = val(row.fileReceivedTime) || val(row.minuteReceivedTime);
    const response = val(row.responseTime) || val(row.finalResponseTime);
    const result = row.inspectionResult ? INSPECTION_RESULT_LABELS[row.inspectionResult] : row.result ? MINUTE_RESULT_LABELS[row.result] : '';
    const extra = [
      pair('الفرع', row.branch), pair('المرجع', row.clientRef), pair('نوع التمويل', row.financingType),
      row.amount !== null && row.amount !== undefined ? pair('المبلغ', fmtNumber(row.amount)) : '',
      pair('الحالة', row.status ? MINUTE_STATUS_LABELS[row.status] : ''), pair('ملاحظات', row.notes),
    ].filter(Boolean).join(' | ');
    return {
      date: d(row.date), request: t(request), received: t(received), response: t(response), result,
      duration: mins(timing.minutes), delay: timing.invalid ? 'غير مكتمل' : timing.delayed ? 'متأخر' : timing.minutes !== null ? 'في الوقت' : '',
      extra,
    };
  }).filter(notEmpty);

  const old = input.legacyLeaves.filter(x => x.employeeId === employeeId);
  const saved = input.leavePermissions.filter(x => x.employeeId === employeeId);
  const leaves = [
    ...old.filter(x => !x.type.includes('إذن')).map(x => ({ sortDate:val(x.startDate), date: recordDate(x.startDate,x.endDate), type: val(x.type), duration: x.unit === 'days' && x.days !== null ? `${fmtNumber(x.days)} يوم` : x.unit === 'hours' && x.hours !== null ? `${fmtNumber(x.hours)} ساعة` : '', notes: val(x.notes) })),
    ...saved.filter(x => x.requestType === 'leave').map(x => ({ sortDate:val(x.date), date: d(x.date), type: val(x.category), duration: '', notes: val(x.notes) })),
  ].filter(notEmpty).sort((a,b) => a.sortDate.localeCompare(b.sortDate)).map(({date,type,duration,notes})=>({date,type,duration,notes}));
  const permissions = [
    ...old.filter(x => x.type.includes('إذن')).map(x => ({ sortDate:val(x.startDate), date: recordDate(x.startDate,x.endDate), type: val(x.type), duration: x.unit === 'days' && x.days !== null ? `${fmtNumber(x.days)} يوم` : x.unit === 'hours' && x.hours !== null ? `${fmtNumber(x.hours)} ساعة` : '', notes: val(x.notes) })),
    ...saved.filter(x => x.requestType === 'permission').map(x => ({ sortDate:val(x.date), date: d(x.date), type: val(x.category), duration: x.durationHours ? `${fmtNumber(x.durationHours)} ساعة` : '', notes: val(x.notes) })),
  ].filter(notEmpty).sort((a,b) => a.sortDate.localeCompare(b.sortDate)).map(({date,type,duration,notes})=>({date,type,duration,notes}));

  const ownAttendance = input.attendance.filter(x => x.employeeId === employeeId).sort((a,b) => a.date.localeCompare(b.date));
  const late = ownAttendance.filter(x => attendanceDelayMinutes(x.arrivalTime) > 0).map(x => ({ date: d(x.date), time: t(x.arrivalTime), duration: mins(attendanceDelayMinutes(x.arrivalTime)), notes: val(x.notes) }));
  const early = ownAttendance.filter(x => earlyDepartureMinutes(x.departureTime) > 0).map(x => ({ date: d(x.date), time: t(x.departureTime), duration: mins(earlyDepartureMinutes(x.departureTime)), notes: val(x.notes) }));

  const observations = input.observations.filter(x => x.employeeId === employeeId).sort((a,b) => (a.date ?? '').localeCompare(b.date ?? '')).map(x => ({
    date: d(x.date), details: [pair('المصدر',x.source), pair('الفرع',x.branch), pair('المرجع',x.reference), pair('التصنيف',x.category), pair('الخطورة',SEVERITY_LABELS[x.severity] ?? x.severity), pair('التفاصيل',x.details), pair('الإجراء',x.correctiveAction), pair('تاريخ الإخطار',d(x.notificationDate)), pair('الحالة',OBSERVATION_STATUS_LABELS[x.status] ?? x.status), pair('تاريخ الإغلاق',d(x.resolutionDate)), pair('متكررة',typeof x.recurrence === 'boolean' ? (x.recurrence ? 'نعم' : 'لا') : ''), pair('المتابعة',x.followUpNotes)].filter(Boolean).join(' | '),
  })).filter(notEmpty);

  return { visits, minutes, leaves, permissions, late, early, observations };
}


function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}

/** تاريخ التعيين بصيغة القالب DD-MM-YYYY */
function dmy(value?: string | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '');
  return match ? `${match[3]}-${match[2]}-${match[1]}` : val(value);
}

function usableColumns(columns: Column[], rows: Record<string, string>[]): Column[] {
  return columns.filter(column => rows.some(row => Boolean(row[column.value])));
}

export async function buildCompleteEmployeePdf(data: CompleteEmployeeData, fonts: { regular: PdfFontSource; bold: PdfFontSource }): Promise<Uint8Array> {
  const doc = new PdfDocument(PAGE_W, PAGE_H);
  doc.addFont('TimesNewRomanPSMT', 'F1', fonts.regular);
  doc.addFont('TimesNewRomanPS-BoldMT', 'F2', fonts.bold);
  const headerImage: PdfImageSource = {
    width: HEADER_IMAGE.width,
    height: HEADER_IMAGE.height,
    rgbFlate: base64ToBytes(HEADER_IMAGE.rgbFlateBase64),
    alphaFlate: base64ToBytes(HEADER_IMAGE.alphaFlateBase64),
  };
  doc.addImage('Im1', headerImage);

  const tables = employeeTables(data);
  const employee = data.employee;
  const pages: PdfPage[] = [];
  const reportHeading = `ملف الموظف / ${val(employee.name)}`;
  const metricsOf = (bold: boolean) => (bold ? fonts.bold.metrics : fonts.regular.metrics);
  let page!: PdfPage;
  let y = 0;
  let sectionNo = 0;

  const newPage = () => {
    page = doc.newPage();
    pages.push(page);
    if (pages.length === 1) {
      // الترويسة: الزخرفة خلف المحتوى + العنوان والعنوان الفرعي بمحاذاة اليمين
      page.image('Im1', IMAGE.x, IMAGE.top, IMAGE.width, IMAGE.height);
      const titleWidth = TITLE_RIGHT - (IMAGE.x + IMAGE.width + 8);
      const lines = wrapText(reportHeading, 12, titleWidth, fonts.bold.metrics);
      lines.forEach((line, index) => page.text(line, { x: LEFT, top: 14 + index * 16, font: 'bold', size: 12, color: C.navy, align: 'right', maxWidth: TITLE_RIGHT - LEFT }));
      const subtitleTop = 14 + lines.length * 16 + 2;
      page.text('اداره المخاطر – شركة كاش للتمويل المتناهي الصغر', { x: LEFT, top: subtitleTop, font: 'bold', size: 12, color: C.navy, align: 'right', maxWidth: TITLE_RIGHT - LEFT });
      y = Math.max(76, subtitleTop + 24); // أسفل شعار الترويسة
    } else {
      page.text(`${reportHeading} — تابع`, { x: LEFT, top: 14, font: 'bold', size: 12, color: C.navy, align: 'right', maxWidth: TITLE_RIGHT - LEFT });
      y = CONTINUED_TOP + 4;
    }
  };
  newPage();

  /** عنوان قسم مرقّم: الرقم على اليمين ثم النص — كحلي عريض 12pt */
  const heading = (title: string, no: number, continued = false) => {
    page.text(`${no}.`, { x: RIGHT - 27, top: y + 4.5, font: 'bold', size: 11, color: C.navy, align: 'right', maxWidth: 20 });
    page.text(continued ? `${title} — تابع` : title, { x: LEFT, top: y + 4.5, font: 'bold', size: 11, color: C.navy, align: 'right', maxWidth: RIGHT - 35 - LEFT });
    y += HEADING_H + 4;
  };
  const SECTION_GAP = 6;

  const fitColumns = (columns: Column[], width: number): Column[] => {
    const total = columns.reduce((sum, col) => sum + col.width, 0);
    return columns.map(col => ({ ...col, width: total > 0 ? (col.width * width) / total : col.width }));
  };

  /**
   * يرسم جدولًا واحدًا أو عدة جداول متجاورة (lanes) بتصميم القالب مع ترقيم الصفحات وتكرار صف الرأس.
   * اللَّين الأول هو الأيمن. الصف لا ينقسم بين صفحتين إلا إذا كان أطول من صفحة كاملة.
   */
  const drawLanes = (title: string, input: Lane[], options: TableOptions, keepColumns = false) => {
    const active = input.filter(lane => lane.rows.length);
    if (!active.length) return;
    const lanes = active.map(lane => ({
      ...lane,
      columns: fitColumns(keepColumns ? lane.columns : usableColumns(lane.columns, lane.rows), lane.width),
    })).filter(lane => lane.columns.length);
    if (!lanes.length) return;
    const no = ++sectionNo;
    const captionH = lanes.some(lane => lane.caption) ? 17 : 0;
    const headerLineH = options.headerSize * 1.3;
    const headerLines = lanes.map(lane => lane.columns.map(col => wrapText(col.label, options.headerSize, col.width - CELL_PAD_X * 2, fonts.bold.metrics)));
    const headerH = Math.max(options.minRow, Math.max(...headerLines.flat().map(lines => lines.length)) * headerLineH + CELL_PAD_Y * 2);
    const wrapped = lanes.map(lane => lane.rows.map(row => lane.columns.map(col =>
      row[col.value] ? wrapText(row[col.value], options.bodySize, col.width - CELL_PAD_X * 2, metricsOf(col.bold ?? options.bodyBold)) : [''])));
    const count = Math.max(...lanes.map(lane => lane.rows.length));
    const lineCount = (index: number) => Math.max(1, ...wrapped.map(lane => lane[index] ? Math.max(1, ...lane[index].map(lines => lines.length)) : 1));
    const partHeight = (lineTotal: number) => Math.max(options.minRow, lineTotal * options.lineH + CELL_PAD_Y * 2);

    const drawHeaderRow = () => {
      lanes.forEach((lane, laneIndex) => {
        let right = lane.x + lane.width;
        lane.columns.forEach((col, colIndex) => {
          const cx = right - col.width;
          page.rect(cx, y, col.width, headerH, { fill: C.navy });
          page.rect(cx, y, col.width, headerH, { stroke: C.border, lineWidth: 0.5 });
          const textLines = headerLines[laneIndex][colIndex];
          const blockTop = y + (headerH - textLines.length * headerLineH) / 2;
          textLines.forEach((line, i) => page.text(line, { x: cx + CELL_PAD_X, top: blockTop + i * headerLineH + (headerLineH - options.headerSize) / 2, font: 'bold', size: options.headerSize, color: C.white, align: 'center', maxWidth: col.width - CELL_PAD_X * 2 }));
          right = cx;
        });
      });
      y += headerH;
    };
    const openPart = (continued: boolean) => {
      if (continued) {
        newPage();
        heading(title, no, true);
      }
      if (captionH) {
        lanes.forEach(lane => {
          if (lane.caption) page.text(lane.caption, { x: lane.x, top: y + 2, font: 'bold', size: 10, color: C.navy, align: 'right', maxWidth: lane.width });
        });
        y += captionH;
      }
      drawHeaderRow();
    };
    const drawRowPart = (index: number, firstLine: number, take: number) => {
      const height = partHeight(take);
      lanes.forEach((lane, laneIndex) => {
        if (!lane.rows[index]) return;
        let right = lane.x + lane.width;
        lane.columns.forEach((col, colIndex) => {
          const cx = right - col.width;
          page.rect(cx, y, col.width, height, { stroke: C.border, lineWidth: 0.5 });
          const subset = wrapped[laneIndex][index][colIndex].slice(firstLine, firstLine + take);
          const blockTop = y + (height - subset.length * options.lineH) / 2;
          subset.forEach((line, i) => page.text(line, {
            x: cx + CELL_PAD_X, top: blockTop + i * options.lineH + (options.lineH - options.bodySize) / 2,
            font: (col.bold ?? options.bodyBold) ? 'bold' : 'regular', size: options.bodySize,
            color: col.color ?? C.black, align: col.align ?? 'center', maxWidth: col.width - CELL_PAD_X * 2,
          }));
          right = cx;
        });
      });
      y += height;
    };

    // الجدول كله في صفحة واحدة متى أمكن: إن لم يتّسع في المتبقي ينتقل بالكامل للصفحة التالية.
    // الانقسام بين الصفحات يبقى فقط للجداول الأطول من صفحة كاملة.
    let wholeHeight = HEADING_H + 4 + captionH + headerH;
    for (let index = 0; index < count; index += 1) wholeHeight += partHeight(lineCount(index));
    const freshCapacity = CONTENT_BOTTOM - (CONTINUED_TOP + 4);
    if (wholeHeight <= freshCapacity) {
      if (y + wholeHeight > CONTENT_BOTTOM) newPage();
    } else if (y + HEADING_H + 4 + captionH + headerH + partHeight(lineCount(0)) > CONTENT_BOTTOM) newPage();
    heading(title, no);
    openPart(false);
    const fullPageLines = Math.floor((CONTENT_BOTTOM - (CONTINUED_TOP + HEADING_H + 4 + captionH + headerH) - CELL_PAD_Y * 2) / options.lineH);
    for (let index = 0; index < count; index += 1) {
      const total = lineCount(index);
      if (total <= fullPageLines && y + partHeight(total) > CONTENT_BOTTOM) openPart(true);
      let first = 0;
      while (first < total) {
        let capacity = Math.floor((CONTENT_BOTTOM - y - CELL_PAD_Y * 2) / options.lineH);
        if (capacity < 1) {
          openPart(true);
          capacity = Math.floor((CONTENT_BOTTOM - y - CELL_PAD_Y * 2) / options.lineH);
        }
        const take = Math.min(total - first, capacity);
        drawRowPart(index, first, take);
        first += take;
        if (first < total) openPart(true);
      }
    }
    y += SECTION_GAP;
  };

  const single = (rows: Record<string, string>[], columns: Column[]): Lane[] => [{ x: LEFT, width: CONTENT_W, columns, rows }];
  const pairLanes = (right: Lane, left: Lane, oneFullIfSolo = false): Lane[] => {
    if (oneFullIfSolo && (!right.rows.length || !left.rows.length)) {
      const only = right.rows.length ? right : left;
      return [{ ...only, x: LEFT, width: CONTENT_W, caption: only.caption }];
    }
    return [right, left];
  };
  const gap = 8;
  const half = (CONTENT_W - gap) / 2;
  const rightX = LEFT + half + gap;

  /* 1. بيانات الموظف */
  {
    const place = [val(employee.governorate), val(employee.branches)].filter(Boolean).join(' - ');
    const sectorBranches = [val(employee.sector), place ? `( ${place} )` : ''].filter(Boolean).join(' – ');
    const status = `${EMPLOYEE_STATUS_LABELS[employee.status] ?? val(employee.status)}${employee.archived ? ' (مؤرشف)' : ''}`;
    const row = { code: val(employee.code), no: val(employee.employeeNo), date: dmy(employee.employmentDate), job: val(employee.jobTitle), status, sector: sectorBranches };
    const columns: Column[] = [
      { label: 'كود الموظف', width: 66, value: 'code', color: C.accent },
      { label: 'رقم الموظف', width: 68, value: 'no' },
      { label: 'تاريخ التعيين', width: 80, value: 'date' },
      { label: 'الوظيفة', width: 90, value: 'job' },
      { label: 'الحالة', width: 56, value: 'status' },
      { label: 'قطاع – الفروع المكلف بها', width: 213, value: 'sector' },
    ];
    drawLanes('بيانات الموظف', single([row], columns), IDENTITY);
  }

  /* 2. ملاحظات على الموظف — صندوق رمادي بنقاط سهمية */
  const profileNotes = [
    ...(val(employee.notes) ? [val(employee.notes)] : []),
    ...(data.employeeNotes ?? []).filter((row) => row.employeeId === employee.id && val(row.note)).map((row) => val(row.note)),
  ];
  if (profileNotes.length) {
    const NOTE_SIZE = 9, NOTE_LINE = 12, NOTE_GAP = 1.5, BOX_TOP = 12, BOX_BOTTOM = 8, BOX_PAD = 8, TEXT_INDENT = 22;
    const textWidth = CONTENT_W - BOX_PAD * 2 - TEXT_INDENT;
    const items = profileNotes.map(note => wrapText(note, NOTE_SIZE, textWidth, fonts.bold.metrics));
    const no = ++sectionNo;
    const itemHeight = (index: number, first: boolean) => items[index].length * NOTE_LINE + (first ? 0 : NOTE_GAP);
    if (y + HEADING_H + 4 + BOX_TOP + itemHeight(0, true) + BOX_BOTTOM > CONTENT_BOTTOM) newPage();
    heading('ملاحظات على الموظف', no);
    let index = 0;
    while (index < items.length) {
      const available = CONTENT_BOTTOM - y - BOX_TOP - BOX_BOTTOM;
      let used = 0;
      let end = index;
      while (end < items.length) {
        const h = itemHeight(end, end === index);
        if (end > index && used + h > available) break;
        used += h;
        end += 1;
      }
      const boxHeight = BOX_TOP + used + BOX_BOTTOM;
      page.rect(LEFT, y, CONTENT_W, boxHeight, { fill: C.notesFill });
      page.rect(LEFT, y, CONTENT_W, boxHeight, { stroke: C.border, lineWidth: 0.5 });
      let cursor = y + BOX_TOP;
      for (let i = index; i < end; i += 1) {
        if (i > index) cursor += NOTE_GAP;
        const center = cursor + NOTE_LINE / 2;
        const bx = RIGHT - BOX_PAD - 5; // سهم صغير يشير لليسار (اتجاه القراءة)
        const py = (top: number) => (PAGE_H - top).toFixed(2);
        page.path(`${(bx + 3.8).toFixed(2)} ${py(center - 3.8)} m ${(bx - 4.4).toFixed(2)} ${py(center)} l ${(bx + 3.8).toFixed(2)} ${py(center + 3.8)} l ${(bx + 1.5).toFixed(2)} ${py(center)} l h`, C.black);
        items[i].forEach((line, lineIndex) => page.text(line, { x: LEFT + BOX_PAD, top: cursor + lineIndex * NOTE_LINE + (NOTE_LINE - NOTE_SIZE) / 2, font: 'bold', size: NOTE_SIZE, color: C.black, align: 'right', maxWidth: textWidth }));
        cursor += items[i].length * NOTE_LINE;
      }
      y += boxHeight;
      index = end;
      if (index < items.length) {
        newPage();
        heading('ملاحظات على الموظف', no, true);
      }
    }
    y += SECTION_GAP;
  }

  /* 3. الزيارات الميدانية */
  if (tables.visits.length) {
    const visitCount = tables.visits.length;
    const visitWord = visitCount === 2 ? 'زيارتان' : visitCount >= 3 && visitCount <= 10 ? 'زيارات' : 'زيارة';
    const title = `الزيارات الميدانية (${visitCount} ${visitWord})`;
    const cut = Math.ceil(tables.visits.length / 2);
    const cols = (w: number): Column[] => [
      { label: 'تاريخ الزيارة', width: w * .29, value: 'date' },
      { label: 'الفرع', width: w * .27, value: 'branch' },
      { label: 'اسم العميل', width: w * .44, value: 'customer', align: 'right' },
    ];
    const rightRows = tables.visits.slice(0, cut).map(row => ({ date: row.date, branch: row.branch, customer: row.customer }));
    const leftRows = tables.visits.slice(cut).map(row => ({ date: row.date, branch: row.branch, customer: row.customer }));
    drawLanes(title, pairLanes({ x: rightX, width: half, columns: cols(half), rows: rightRows }, { x: LEFT, width: half, columns: cols(half), rows: leftRows }, true), DENSE, true);
  }

  /* 4. الإجازات والأذونات */
  if (tables.leaves.length || tables.permissions.length) {
    const cols = (w: number): Column[] => [
      { label: 'التاريخ', width: w * .28, value: 'date' },
      { label: 'النوع', width: w * .35, value: 'type' },
      { label: 'المدة', width: w * .18, value: 'duration' },
      { label: 'الملاحظات', width: w * .19, value: 'notes', align: 'right' },
    ];
    drawLanes('الإجازات والأذونات', pairLanes(
      { x: rightX, width: half, columns: cols(half), rows: tables.leaves, caption: 'الإجازات' },
      { x: LEFT, width: half, columns: cols(half), rows: tables.permissions, caption: 'الأذونات' },
      true,
    ), DENSE);
  }

  /* 5. محاضر يومية */
  if (tables.minutes.length) {
    const definitions: Column[] = [
      { label: 'التاريخ', width: 54, value: 'date' }, { label: 'طلب الملف', width: 48, value: 'request' }, { label: 'استلام الملف', width: 52, value: 'received' },
      { label: 'الرد على الملف', width: 52, value: 'response' }, { label: 'نتيجة الفحص', width: 64, value: 'result' }, { label: 'مدة الفحص', width: 54, value: 'duration' },
      { label: 'حالة التأخير', width: 54, value: 'delay' }, { label: 'بيانات أخرى', width: 195, value: 'extra', align: 'right' },
    ];
    drawLanes('محاضر يومية', single(tables.minutes, definitions), DENSE);
  }

  /* 6. التأخيرات */
  if (tables.late.length || tables.early.length) {
    const cols = (w: number): Column[] => [
      { label: 'التاريخ', width: w * .23, value: 'date' }, { label: 'الوقت', width: w * .21, value: 'time' },
      { label: 'المدة', width: w * .22, value: 'duration' }, { label: 'ملاحظات', width: w * .34, value: 'notes', align: 'right' },
    ];
    drawLanes('التأخيرات', pairLanes(
      { x: rightX, width: half, columns: cols(half), rows: tables.late, caption: 'تأخر الحضور' },
      { x: LEFT, width: half, columns: cols(half), rows: tables.early, caption: 'الانصراف المبكر' },
      true,
    ), DENSE);
  }

  /* 7. الملاحظات والمتابعات */
  if (tables.observations.length) {
    drawLanes('الملاحظات والمتابعات', single(tables.observations, [
      { label: 'التاريخ', width: 62, value: 'date' },
      { label: 'التفاصيل', width: CONTENT_W - 62, value: 'details', align: 'right' },
    ]), DENSE);
  }

  /* التذييل: خط علوي رفيع C9D6E2 ونص رمادي متوسّط كما في القالب */
  pages.forEach((current, index) => {
    current.line(LEFT, FOOTER_RULE_TOP, RIGHT, FOOTER_RULE_TOP, C.footerRule, 0.5);
    current.text(`كاش للتمويل متناهي الصغر — ملف الموظف — صفحة ${index + 1} من ${pages.length}`, { x: LEFT, top: FOOTER_RULE_TOP + 4.5, font: 'regular', size: 10, color: C.footerText, align: 'center', maxWidth: CONTENT_W });
    doc.addPage(current);
  });
  return doc.build();
}

export function employeePdfFileName(employee: Employee): string {
  const safe = `${employee.employeeNo}-${employee.name}`.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/[^\w\u0600-\u06FF.-]+/g, '');
  return `employee-${safe || employee.id}.pdf`;
}
