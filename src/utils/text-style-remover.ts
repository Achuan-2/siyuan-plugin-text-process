function removeCssDeclarations(html: string, propRegex: RegExp): string {
    return html.replace(/\sstyle=(["'])([^"']*)\1/gi, (_match, quote: string, styleValue: string) => {
        const remaining = styleValue
            .split(";")
            .map(part => part.trim())
            .filter(part => part.length > 0 && !propRegex.test(part));
        if (remaining.length === 0) {
            return "";
        }
        return ` style=${quote}${remaining.join("; ")};${quote}`;
    });
}

function unwrapTags(html: string, tagPattern: string): string {
    const regex = new RegExp(`<(?:${tagPattern})(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:${tagPattern})>`, "gi");
    let current = html;
    let next = current.replace(regex, "$1");
    while (next !== current) {
        current = next;
        next = current.replace(regex, "$1");
    }
    return next;
}

export function stripBoldFromMarkdown(text: string): string {
    return text
        .replace(/\*\*\*([^\s*](?:.*?[^\s*])?)\*\*\*/g, "*$1*")
        .replace(/___([^\s_](?:.*?[^\s_])?)___/g, "_$1_")
        .replace(/\*\*([^\s*](?:.*?[^\s*])?)\*\*/g, "$1")
        .replace(/(?<![\p{L}\p{N}_])__([^\s_](?:.*?[^\s_])?)__(?![\p{L}\p{N}_])/gu, "$1");
}

export function stripItalicFromMarkdown(text: string): string {
    return text
        .replace(/\*\*\*([^\s*](?:.*?[^\s*])?)\*\*\*/g, "**$1**")
        .replace(/___([^\s_](?:.*?[^\s_])?)___/g, "__$1__")
        .replace(/(?<!\*)\*(?!\*)([^\s*](?:[^*]*?[^\s*])?)\*(?!\*)/g, "$1")
        .replace(/(?<![\p{L}\p{N}_])_(?!_)([^\s_](?:[^_]*?[^\s_])?)_(?![\p{L}\p{N}_])/gu, "$1");
}

export function stripBoldFromHtml(html: string): string {
    const unwrapped = unwrapTags(html, "strong|b");
    return removeCssDeclarations(
        unwrapped,
        /^font-weight\s*:\s*(?:bold|bolder|[6-9]00)(?:\s*!important)?$/i
    );
}

export function stripItalicFromHtml(html: string): string {
    const unwrapped = unwrapTags(html, "em|i");
    return removeCssDeclarations(
        unwrapped,
        /^font-style\s*:\s*(?:italic|oblique)(?:\s*!important)?$/i
    );
}

export function stripInlineDataTypeFromSiyuanDom(
    domHtml: string,
    targetType: "strong" | "em"
): string {
    return domHtml.replace(
        /<span([^>]*?)data-type="([^"]+)"([^>]*)>([\s\S]*?)<\/span>/gi,
        (fullMatch, before: string, dataType: string, after: string, inner: string) => {
            const types = dataType.trim().split(/\s+/).filter(Boolean);
            if (!types.includes(targetType)) {
                return fullMatch;
            }
            const remaining = types.filter(t => t !== targetType);
            if (remaining.length === 0) {
                return inner;
            }
            return `<span${before}data-type="${remaining.join(" ")}"${after}>${inner}</span>`;
        }
    );
}
