function formatNumber(value, digits = 4) {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Number(value.toFixed(digits));
  return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/\.?0+$/, '');
}

function parseNumberTokens(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed) return { numbers: [] };

  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(trimmed)) {
    return { numbers: [Number(trimmed.replace(/,/g, ''))] };
  }

  const parts = trimmed.split(/[,\s，]+/).filter(Boolean);
  const numbers = [];
  const invalid = [];

  for (const part of parts) {
    const normalized = part.replace(/，/g, ',');
    const value = Number(normalized);
    if (!Number.isFinite(value)) invalid.push(part);
    else numbers.push(value);
  }

  if (invalid.length) return { numbers, error: `无法识别: ${invalid.join(', ')}` };
  return { numbers };
}

function parseInputLines(inputText) {
  return String(inputText || '')
    .split(/\r?\n/)
    .map((source, index) => ({ index: index + 1, source: source.trim() }))
    .filter((line) => line.source);
}

function parsePlateCount(rawValue) {
  const text = String(rawValue ?? '').trim();
  const value = Number(text);
  if (!text || !Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    return { error: '总排数必须是大于等于 1 的整数。' };
  }
  return { value };
}

function printCount(total, qty) {
  return Math.ceil(total / Math.max(1, Number(qty) || 1));
}

function minQtyForPrintCount(total, maxPrintCount) {
  return Math.max(1, Math.ceil(total / Math.max(1, maxPrintCount)));
}

function isMaxPrintCountFeasible(rows, plateCount, maxPrintCount) {
  const minTotalQty = rows.reduce((sum, row) => sum + minQtyForPrintCount(row.total, maxPrintCount), 0);
  return minTotalQty <= plateCount;
}

function findMinMaxPrintCount(rows, plateCount) {
  let low = 1;
  let high = Math.max(...rows.map((row) => Math.ceil(row.total)));
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (isMaxPrintCountFeasible(rows, plateCount, mid)) high = mid;
    else low = mid + 1;
  }
  return low;
}

function assignLayoutQuantities(rows, plateCount) {
  const maxPrintCount = findMinMaxPrintCount(rows, plateCount);
  rows.forEach((row) => {
    row.qty = minQtyForPrintCount(row.total, maxPrintCount);
  });

  let assigned = rows.reduce((sum, row) => sum + row.qty, 0);
  while (assigned < plateCount) {
    const target = [...rows].sort((a, b) => {
      const aPrint = printCount(a.total, a.qty);
      const bPrint = printCount(b.total, b.qty);
      const aNextPrint = printCount(a.total, a.qty + 1);
      const bNextPrint = printCount(b.total, b.qty + 1);
      const aGain = aPrint - aNextPrint;
      const bGain = bPrint - bNextPrint;
      return bGain - aGain
        || bPrint - aPrint
        || b.total - a.total
        || a.index - b.index;
    })[0];
    target.qty += 1;
    assigned += 1;
  }
}

function calculateLayout(inputText, plateCountRaw) {
  const plate = parsePlateCount(plateCountRaw);
  if (plate.error) return { ok: false, errors: [plate.error], rows: [] };

  const parsedRows = [];
  const errors = [];
  for (const line of parseInputLines(inputText)) {
    const parsed = parseNumberTokens(line.source);
    if (parsed.error) {
      errors.push(`第 ${line.index} 行 ${parsed.error}`);
      continue;
    }
    if (!parsed.numbers.length) continue;
    const total = parsed.numbers.reduce((sum, value) => sum + value, 0);
    if (total <= 0) {
      errors.push(`第 ${line.index} 行合计必须大于 0。`);
      continue;
    }
    parsedRows.push({ ...line, numbers: parsed.numbers, total });
  }

  if (errors.length) return { ok: false, errors, rows: [] };
  if (!parsedRows.length) return { ok: false, errors: ['没有可计算的数据。'], rows: [] };

  const grandTotal = parsedRows.reduce((sum, row) => sum + row.total, 0);
  if (grandTotal <= 0) return { ok: false, errors: ['总数量为 0，无法排版。'], rows: [] };
  if (parsedRows.length > plate.value) {
    return {
      ok: false,
      errors: [`有效数据 ${parsedRows.length} 行，总排数 ${plate.value}，无法同时满足每项至少 1 且总和等于总排数。`],
      rows: [],
    };
  }

  const parameter = grandTotal / plate.value;
  const rows = parsedRows.map((row) => {
    const exact = row.total / parameter;
    return { ...row, exact, qty: 1 };
  });

  assignLayoutQuantities(rows, plate.value);

  const assigned = rows.reduce((sum, row) => sum + row.qty, 0);
  if (assigned !== plate.value || rows.some((row) => row.qty < 1)) {
    return { ok: false, errors: ['排版校验失败：排版数量总和未能精确等于总排数。'], rows: [] };
  }

  return {
    ok: true,
    errors: [],
    summary: { grandTotal, plateCount: plate.value, parameter, itemCount: rows.length, totalQty: assigned },
    rows: rows.map((row) => ({
      index: row.index,
      source: row.source,
      total: row.total,
      exact: row.exact,
      qty: row.qty,
      printCount: printCount(row.total, row.qty),
    })),
  };
}

function calculateSum(inputText) {
  const rows = [];
  const errors = [];
  for (const line of parseInputLines(inputText)) {
    const parsed = parseNumberTokens(line.source);
    if (parsed.error) {
      errors.push(`第 ${line.index} 行 ${parsed.error}`);
      continue;
    }
    if (!parsed.numbers.length) continue;
    rows.push({
      index: line.index,
      source: line.source,
      expression: parsed.numbers.map((value) => formatNumber(value)).join(' + '),
      value: parsed.numbers.reduce((sum, value) => sum + value, 0),
    });
  }
  if (!rows.length && !errors.length) errors.push('没有可计算的数据。');
  return {
    ok: errors.length === 0,
    errors,
    rows,
    summary: { grandTotal: rows.reduce((sum, row) => sum + row.value, 0), itemCount: rows.length },
  };
}

function calculateDivide(inputText) {
  const rows = [];
  const errors = [];
  for (const line of parseInputLines(inputText)) {
    const parsed = parseNumberTokens(line.source);
    if (parsed.error) {
      errors.push(`第 ${line.index} 行 ${parsed.error}`);
      continue;
    }
    if (!parsed.numbers.length) continue;
    if (parsed.numbers.slice(1).some((value) => value === 0)) {
      errors.push(`第 ${line.index} 行包含除数 0。`);
      continue;
    }
    const value = parsed.numbers.slice(1).reduce((result, item) => result / item, parsed.numbers[0]);
    rows.push({ index: line.index, source: line.source, expression: parsed.numbers.map((item) => formatNumber(item)).join(' / '), value });
  }
  if (!rows.length && !errors.length) errors.push('没有可计算的数据。');
  return { ok: errors.length === 0, errors, rows, summary: { itemCount: rows.length } };
}

module.exports = { calculateDivide, calculateLayout, calculateSum, formatNumber };
