import { read, utils, type WorkBook } from 'xlsx';
import { checkArchive } from './office';

const maxRows = 10000;
const maxCols = 64;
const pageSize = 200;

let book: WorkBook;
function page(sheet: number, current: number) {
  const names = book.SheetNames;
  const table = book.Sheets[names[sheet]!]!;
  const last = utils.decode_range(table['!fullref'] || table['!ref'] || 'A1').e;
  const total = Math.min(maxRows, last.r + 1);
  const columns = Array.from({ length: Math.min(maxCols, last.c + 1) }, (_, i) => utils.encode_col(i));
  const start = (current - 1) * pageSize;
  const range = { s: { r: start, c: 0 }, e: { r: Math.min(start + pageSize, total) - 1, c: columns.length - 1 } };
  const rows = utils
    .sheet_to_json<string[]>(table, { header: 1, range, raw: false, blankrows: true })
    .map((cells, i) => ({ number: start + i + 1, cells: cells.map((cell) => String(cell).slice(0, 1024)) }));
  return {
    names,
    sheet,
    columns,
    rows,
    total,
    current,
    pageSize,
    limited: last.r >= maxRows || last.c >= maxCols || total === maxRows,
  };
}
export type SheetPage = ReturnType<typeof page>;

self.onmessage = ({ data: { buffer, ext, sheet = 0, current = 1 } }) => {
  try {
    if (buffer) {
      const options = { dense: true, cellFormula: false, cellHTML: false, sheetRows: maxRows };
      if (ext === 'xlsx') {
        checkArchive(buffer);
        book = read(buffer, { ...options, type: 'array' });
      } else {
        const text = new TextDecoder().decode(buffer);
        book = read(text, { ...options, type: 'string', raw: true, FS: ext === 'tsv' ? '\t' : ',' });
      }
    }
    self.postMessage(page(sheet, current));
  } catch {
    self.postMessage(null);
  }
};
