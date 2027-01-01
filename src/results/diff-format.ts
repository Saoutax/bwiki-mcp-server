const NAMED_ENTITIES: Record<string, string> = {
    '&lt;': '<',
    '&gt;': '>',
    '&amp;': '&',
    '&quot;': '"',
    '&apos;': "'",
    '&nbsp;': ' ',
};

const decodeEntities = (text: string): string =>
    text
        .replaceAll(/&#x([0-9a-fA-F]+);/g, (_, code) => {
            const cp = Number.parseInt(code, 16);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
        })
        .replaceAll(/&#(\d+);/g, (_, code) => {
            const cp = Number.parseInt(code, 10);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
        })
        .replaceAll(/&(?:lt|gt|amp|quot|apos|nbsp);/g, m => NAMED_ENTITIES[m] ?? m);

const stripTags = (html: string): string => decodeEntities(html.replaceAll(/<[^>]+>/g, '')).trim();

interface Cell {
    className: string;
    inner: string;
}

const extractCells = (rowHtml: string): Cell[] => {
    const cells: Cell[] = [];
    const cellRegex = /<td\b([^>]*)>([\s\S]*?)<\/td>/gi;
    let match;
    while ((match = cellRegex.exec(rowHtml)) !== null) {
        const classMatch = match[1].match(/class\s*=\s*"([^"]*)"/i);
        cells.push({
            className: classMatch ? classMatch[1] : '',
            inner: match[2],
        });
    }
    return cells;
};

const findCell = (cells: Cell[], classFragment: string): Cell | undefined =>
    cells.find(c => c.className.includes(classFragment));

// 行号单元格的文案随界面语言而变（如「第 5 行」），故先认英文 "Line N"，
// 再退回其中任意数字。
const hunkLineNumber = (text: string): string | undefined => {
    const english = text.match(/Line\s+(\d+)/i);
    if (english) {
        return english[1];
    }
    return text.match(/(\d+)/)?.[1];
};

const inlineDiffToText = (html: string): string => {
    if (!html) {
        return '';
    }

    const lines: string[] = [];
    const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;

    while ((rowMatch = rowRegex.exec(html)) !== null) {
        const cells = extractCells(rowMatch[1]);

        const linenoCell = findCell(cells, 'diff-lineno');
        if (linenoCell) {
            const lineNumber = hunkLineNumber(stripTags(linenoCell.inner));
            if (lineNumber !== undefined) {
                lines.push(`@@ Line ${lineNumber} @@`);
            }
            // 行号行之外不再有 context/deleted/added 单元格，
            // 但不应直接跳过：某些皮肤把行号与内容放在同一行。
        }

        const contextCell = findCell(cells, 'diff-context');
        if (contextCell) {
            lines.push(`  ${stripTags(contextCell.inner)}`);
            continue;
        }

        const deleted = findCell(cells, 'diff-deletedline');
        const added = findCell(cells, 'diff-addedline');

        if (deleted) {
            lines.push(`- ${stripTags(deleted.inner)}`);
        }
        if (added) {
            lines.push(`+ ${stripTags(added.inner)}`);
        }
    }

    return lines.join('\n');
};

export { inlineDiffToText };
