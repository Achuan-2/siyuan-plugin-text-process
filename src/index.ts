import {
    Plugin,
    showMessage,
    confirm,
    Dialog,
    Menu,
    openTab,
    adaptHotkey,
    getFrontend,
    getBackend,
    IModel,
    Protyle,
    openWindow,
    IOperation,
    Constants,
    openMobileFileById,
    lockScreen,
    ICard,
    ICardData,
    platformUtils
} from "siyuan";

import { appendBlock, deleteBlock, setBlockAttrs, getBlockAttrs, pushMsg, pushErrMsg, sql, refreshSql, renderSprig, getChildBlocks, insertBlock, renameDocByID, prependBlock, updateBlock, createDocWithMd, getDoc, getBlockKramdown, getBlockDOM, exportMdContent } from "./api";
import "@/index.scss";


import { SettingUtils } from "./libs/setting-utils";
import { convertOfficeListToHtml } from "./utils/list-converter";
import {
    convertLatexMath,
    extractWordMath,
    shouldUseOfficeMathBlock,
    WordMathConversionResult,
} from "./utils/latex-converter";
import { isOfficeHTML, readNativeOfficeMathHTML } from "./utils/office-clipboard";
import {
    stripBoldFromHtml,
    stripBoldFromMarkdown,
    stripInlineDataTypeFromSiyuanDom,
    stripItalicFromHtml,
    stripItalicFromMarkdown,
} from "./utils/text-style-remover";

const STORAGE_NAME = "config";
const SETTINGS_NAME = "settings";
const OFFICE_MATH_HTML = /(?:<m:oMath(?:Para)?\b|msEquation)/i;

function restoreOfficeMathBlockDOM(
    blockDOM: string,
    formulas: WordMathConversionResult["formulas"],
    lute: any,
    inlineAll = false,
): string {
    const parser = new DOMParser();
    const doc = parser.parseFromString(blockDOM, "text/html");

    formulas.forEach(({ token, markdown }) => {
        const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
        let tokenNode: Text | undefined;
        while (walker.nextNode()) {
            if (walker.currentNode.textContent?.includes(token)) {
                tokenNode = walker.currentNode as Text;
                break;
            }
        }
        if (!tokenNode || !tokenNode.parentElement) {
            return;
        }

        const blockElement = tokenNode.parentElement.closest<HTMLElement>("[data-type^='Node']");
        const latex = markdown.replace(/^\$\$\s*|\s*\$\$$/g, "").replace(/^\$|\$$/g, "");
        if (blockElement && shouldUseOfficeMathBlock(blockElement.textContent, token, inlineAll)) {
            const displayMarkdown = `$$\n${latex}\n$$`;
            const formulaDoc = parser.parseFromString(lute.Md2BlockDOM(displayMarkdown), "text/html");
            const formulaBlocks = Array.from(formulaDoc.body.children).map(item => item.cloneNode(true));
            if (formulaBlocks.length > 0) {
                blockElement.replaceWith(...formulaBlocks);
                return;
            }
        }

        const mathElement = doc.createElement("span");
        mathElement.setAttribute("data-type", "inline-math");
        mathElement.setAttribute("data-subtype", "math");
        mathElement.setAttribute("data-content", latex);
        mathElement.textContent = latex;

        const content = tokenNode.textContent || "";
        const tokenIndex = content.indexOf(token);
        const fragment = doc.createDocumentFragment();
        if (tokenIndex > 0) {
            fragment.append(content.slice(0, tokenIndex));
        }
        fragment.append(mathElement);
        if (tokenIndex + token.length < content.length) {
            fragment.append(content.slice(tokenIndex + token.length));
        }
        tokenNode.replaceWith(fragment);
    });

    return doc.body.innerHTML;
}

export default class PluginText extends Plugin {
    private isMobile: boolean;
    private settingUtils: SettingUtils;
    private topBarElement: HTMLElement;
    private readonly boundPasteHandler = this.eventBusPaste.bind(this);
    private readonly boundNativePasteHandler = this.captureNativeOfficeMathPaste.bind(this);
    private readonly boundBlockMenuHandler = this.handleBlockMenu.bind(this);
    private readonly boundContentMenuHandler = this.handleContentMenu.bind(this);
    private nativeOfficeMathPaste?: { html: string, capturedAt: number };

    async onload() {
        const frontEnd = getFrontend();
        this.isMobile = frontEnd === "mobile" || frontEnd === "browser-mobile";
        // 设置配置默认值
        this.data[STORAGE_NAME] = {
            LaTeXConversion: false,
            removeNewlines: false,
            removeSpaces: false,
            removeEmptyLines: false, // 新增去除空行选项
            addEmptyLines: false, // 新增添加空行选项
            pptList: false,
            removeSuperscript: false,  // Add new option
            removeLinks: false, // Add new option
            removeBold: false,
            removeItalic: false,
            autoLink: false, // Add new option
            inlineLatex: false,  // Add inlineLatex here
            preserveOfficeColors: false, // 保留 Office 来源富文本颜色
            preserveOtherColors: false, // 保留其他来源富文本颜色
            fullWidthToHalfWidth: false // 添加全角转半角选项
        }
        await this.loadData(STORAGE_NAME);
        // 兼容旧版单一“保留富文本颜色”配置：旧选项开启时，升级后两个来源都继续保留颜色。
        const pasteConfig = this.data[STORAGE_NAME];
        if (typeof pasteConfig.preserveOfficeColors !== "boolean") {
            pasteConfig.preserveOfficeColors = pasteConfig.preserveColors ?? false;
        }
        if (typeof pasteConfig.preserveOtherColors !== "boolean") {
            pasteConfig.preserveOtherColors = pasteConfig.preserveColors ?? false;
        }
        // console.log(this.data[STORAGE_NAME]);

        this.settingUtils = new SettingUtils({
            plugin: this, name: SETTINGS_NAME
        });

        this.settingUtils.addItem({
            key: "copyFirstLevelSymbol",
            value: "■",
            type: "textinput",
            title: this.i18n.settings.copyFirstLevelSymbol.title,
            description: this.i18n.settings.copyFirstLevelSymbol.description,
        });
        this.settingUtils.addItem({
            key: "copyMultiLevelSymbol",
            value: "■○",
            type: "textinput",
            title: this.i18n.settings.copyMultiLevelSymbol.title,
            description: this.i18n.settings.copyMultiLevelSymbol.description,
        });
        this.settingUtils.addItem({
            key: "copyHeadingSymbol",
            value: "❤️⭐️💡",
            type: "textinput",
            title: this.i18n.settings.copyHeadingSymbol.title,
            description: this.i18n.settings.copyHeadingSymbol.description,
        });
        await this.settingUtils.load(); //导入配置并合并
        // 在思源清理 Office HTML 前记录公式标记，插件事件收到的 HTML 已不包含条件注释中的 OMML。
        document.addEventListener("paste", this.boundNativePasteHandler, true);
        // 监听粘贴事件
        this.eventBus.on("paste", this.boundPasteHandler);
        const topBarElement = this.addTopBar({
            icon: "iconPaste",
            title: this.i18n.addTopBarIcon,
            position: "right",
            callback: () => {
                if (this.isMobile) {
                    this.addMenu();
                } else {
                    let rect = topBarElement.getBoundingClientRect();
                    // 如果被隐藏，则使用更多按钮
                    if (rect.width === 0) {
                        rect = document.querySelector("#barMore").getBoundingClientRect();
                    }
                    if (rect.width === 0) {
                        rect = document.querySelector("#barPlugins").getBoundingClientRect();
                    }
                    this.addMenu(rect);
                }
            }
        });
        this.topBarElement = topBarElement;
        // 更新顶栏按钮背景色
        this.updateTopBarBackground();

        // 添加块菜单
        this.eventBus.on('click-blockicon', this.boundBlockMenuHandler);
        this.eventBus.on('open-menu-content', this.boundContentMenuHandler);
    }


    onLayoutReady() {

    }

    async onunload() {
        document.removeEventListener("paste", this.boundNativePasteHandler, true);
        this.eventBus.off("paste", this.boundPasteHandler);
        this.eventBus.off('click-blockicon', this.boundBlockMenuHandler);
        this.eventBus.off('open-menu-content', this.boundContentMenuHandler);
        console.log("onunload");
    }


    uninstall() {
        document.removeEventListener("paste", this.boundNativePasteHandler, true);
        this.eventBus.off("paste", this.boundPasteHandler);
        this.eventBus.off('click-blockicon', this.boundBlockMenuHandler);
        this.eventBus.off('open-menu-content', this.boundContentMenuHandler);
        console.log("uninstall");
    }

    private transformSelectedText(range: Range, transform: (text: string) => string): boolean {
        if (!range || range.collapsed) return false;
        const selectedText = range.toString();
        if (!selectedText) return false;

        const newText = transform(selectedText);
        if (newText === selectedText) return false;

        range.deleteContents();
        const textNode = document.createTextNode(newText);
        range.insertNode(textNode);

        const selection = window.getSelection();
        if (selection) {
            const newRange = document.createRange();
            newRange.setStartAfter(textNode);
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
        }

        return true;
    }

    private saveViaTransaction(protyleElem: HTMLElement) {
        if (!protyleElem) return;
        let e = document.createEvent('HTMLEvents');
        e.initEvent('input', true, false);
        protyleElem.dispatchEvent(e);
    }

    private convertHalfWidthText(text: string): string {
        function toFullWidthChar(ch: string) {
            if (ch === ' ') return '\u3000';
            const code = ch.charCodeAt(0);
            // Skip English letters.
            if ((code >= 0x41 && code <= 0x5A) || (code >= 0x61 && code <= 0x7A)) {
                return ch;
            }
            // Skip digits.
            if (code >= 0x30 && code <= 0x39) {
                return ch;
            }
            // Convert ASCII visible characters.
            if (code >= 0x21 && code <= 0x7E) {
                return String.fromCharCode(code + 0xFEE0);
            }
            return ch;
        }

        let result = '';
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            // Preserve decimal point between digits, e.g. 7.28.
            if (ch === '.' && i > 0 && i < text.length - 1 && /\d/.test(text[i - 1]) && /\d/.test(text[i + 1])) {
                result += ch;
            } else {
                result += toFullWidthChar(ch);
            }
        }
        return result;
    }

    private removeNewlinesAndSpacesFromText(text: string): string {
        const whitespacePattern = /[\s\u00a0\u200b\u202f\u3000]+/g;
        return text.replace(whitespacePattern, (match, offset, source) => {
            const previousCharacters = source.slice(0, offset).match(/[^\s\u00a0\u200b\u202f\u3000]/g);
            const previousCharacter = previousCharacters?.[previousCharacters.length - 1] || '';
            const nextCharacter = source.slice(offset + match.length).match(/[^\s\u00a0\u200b\u202f\u3000]/)?.[0] || '';
            if (!previousCharacter || !nextCharacter) return '';

            const isPreviousChinese = /[^\x00-\xff]/.test(previousCharacter);
            const isNextChinese = /[^\x00-\xff]/.test(nextCharacter);
            return isPreviousChinese && isNextChinese ? '' : ' ';
        });
    }

    private removeSuperscriptInRange(range: Range): boolean {
        if (!range || range.collapsed) return false;

        const fragment = range.cloneContents();
        let changed = false;

        const supNodes = fragment.querySelectorAll('sup, span[data-type*="sup"]');
        supNodes.forEach((node) => {
            // Remove superscript node content entirely.
            node.remove();
            changed = true;
        });

        const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
        const textNodes: Node[] = [];
        while (walker.nextNode()) {
            textNodes.push(walker.currentNode);
        }

        textNodes.forEach((node) => {
            const oldValue = node.nodeValue ?? '';
            // Remove common Unicode superscript characters directly.
            const newValue = oldValue.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱᵃᵇᶜᵈᵉᶠᵍʰʲᵏˡᵐᵒᵖʳˢᵗᵘᵛʷˣʸᶻ]/g, '');
            if (newValue !== oldValue) {
                node.nodeValue = newValue;
                changed = true;
            }
        });

        if (!changed) return false;

        range.deleteContents();
        range.insertNode(fragment);
        return true;
    }

    private handleContentMenu(event: CustomEvent<any>) {
        const { menu, range, protyle } = event.detail || {};
        if (!menu || !range) return;

        if (range.collapsed) {
            const headingLevels = [1, 2, 3, 4, 5, 6];
            const insertAdjustedClipboard = async (transform: (text: string) => string) => {
                const text = await platformUtils.readText();
                if (typeof text !== 'string') return;
                if (!text) {
                    showMessage((this.i18n as any).messages.clipboardEmpty);
                    return;
                }

                const adjustedText = transform(text);

                // Find current block ID
                let node = range.startContainer as Node;
                while (node && node.nodeType !== Node.ELEMENT_NODE) {
                    node = node.parentNode;
                }
                const currentBlockId = (node as Element)?.closest('[data-node-id]')?.getAttribute('data-node-id');

                if (currentBlockId) {
                    await insertBlock("markdown", adjustedText, undefined, currentBlockId);
                } else {
                    await platformUtils.writeText(adjustedText);
                    document.execCommand("paste");
                }
            };

            const submenu = [{
                label: (this.i18n as any).headingNone,
                click: async () => {
                    await insertAdjustedClipboard(text => this.convertMarkdownHeadingsToBold(text));
                }
            }, ...headingLevels.map(level => ({
                label: (this.i18n as any).headingLevel.replace("${level}", level.toString()),
                click: async () => {
                    await insertAdjustedClipboard(text => this.adjustMarkdownHeadingLevels(text, level));
                }
            }))];

            menu.addItem({
                icon: "#iconH2",
                label: (this.i18n as any).adjustHeading,
                submenu
            });

            menu.addItem({
                icon: "iconLink",
                label: (this.i18n.blockOperations as any).autoLink,
                click: async () => {
                    let text = await platformUtils.readText();
                    if (typeof text !== 'string' || !text) {
                        showMessage((this.i18n as any).messages.clipboardEmpty);
                        return;
                    }

                    const urlRegex = /(?<![\[\(])(https?:\/\/[^\s\u4e00-\u9fa5<">]+)(?![\]\)])/g;
                    if (!urlRegex.test(text)) {
                        // If no links found, just insert as plain text or ignore?
                        // User likely wants it to be processed.
                        // For consistency with other features, we insert if changed.
                    }

                    const html = text.replace(urlRegex, '<span data-type="a" data-href="$1">$1</span>');
                    if (html === text) {
                        // Optionally show message if no links detected?
                        // But let's follow the standard pattern.
                    }

                    const fragment = document.createRange().createContextualFragment(html);
                    range.insertNode(fragment);
                    
                    if (protyle?.wysiwyg?.element) {
                        this.saveViaTransaction(protyle.wysiwyg.element);
                    }
                }
            });

            menu.addItem({
                icon: "iconPaste",
                label: (this.i18n as any).pasteAndRemoveNewlines,
                click: async () => {
                    let text = await platformUtils.readText();
                    if (typeof text !== 'string' || !text) {
                        showMessage((this.i18n as any).messages.clipboardEmpty);
                        return;
                    }

                    text = text.replace(/\n(?=[a-zA-Z])/g, ' ').replace(/\n/g, '');
                    range.insertNode(document.createTextNode(text));

                    if (protyle?.wysiwyg?.element) {
                        this.saveViaTransaction(protyle.wysiwyg.element);
                    }
                }
            });

            menu.addItem({
                icon: "iconPaste",
                label: (this.i18n as any).pasteAndRemoveSpaces,
                click: async () => {
                    let text = await platformUtils.readText();
                    if (typeof text !== 'string' || !text) {
                        showMessage((this.i18n as any).messages.clipboardEmpty);
                        return;
                    }

                    text = text.replace(/[^\S\n]/g, '');
                    range.insertNode(document.createTextNode(text));

                    if (protyle?.wysiwyg?.element) {
                        this.saveViaTransaction(protyle.wysiwyg.element);
                    }
                }
            });

            menu.addItem({
                icon: "iconPaste",
                label: (this.i18n as any).pasteAndRemoveNewlinesAndSpaces,
                click: async () => {
                    let text = await platformUtils.readText();
                    if (typeof text !== 'string' || !text) {
                        showMessage((this.i18n as any).messages.clipboardEmpty);
                        return;
                    }

                    text = this.removeNewlinesAndSpacesFromText(text);
                    range.insertNode(document.createTextNode(text));

                    if (protyle?.wysiwyg?.element) {
                        this.saveViaTransaction(protyle.wysiwyg.element);
                    }
                }
            });
            return;
        }

        const ops = [
            {
                label: '去除上标',
                apply: (targetRange: Range) => this.removeSuperscriptInRange(targetRange)
            },
            {
                label: '去除空格',
                run: (text: string) => text.replace(/[^\S\n]/g, '')
            },
            {
                label: '去除换行',
                run: (text: string) => text.replace(/\n(?=[a-zA-Z])/g, ' ').replace(/\n/g, '')
            },
            {
                label: '英文符号转中文符号',
                run: (text: string) => {
                    let singleQuoteIsOpen = false;
                    let doubleQuoteIsOpen = false;
                    const symbolMap = {
                        ',': '，',
                        ':': '：',
                        ';': '；',
                        '!': '！',
                        '?': '？',
                        '(': '（',
                        ')': '）',
                    };

                    let converted = text.replace(/['",;:!?()]/g, (match) => {
                        if (match === "'") {
                            singleQuoteIsOpen = !singleQuoteIsOpen;
                            return singleQuoteIsOpen ? '‘' : '’';
                        }
                        if (match === '"') {
                            doubleQuoteIsOpen = !doubleQuoteIsOpen;
                            return doubleQuoteIsOpen ? '“' : '”';
                        }
                        return symbolMap[match] || match;
                    });

                    // Convert non-decimal dots to Chinese full stop while preserving x.y patterns.
                    converted = converted.replace(/(?<!\d)\.(?!\d)/g, '。');
                    return converted;
                }
            },
            {
                label: '中文符号转英文符号',
                run: (text: string) => text.replace(/(。|，|；|！|？|（|）|：|“|”|‘|’|【|】|｛|｝)/g, (match) => ({
                    '。': '.',
                    '，': ',',
                    '；': ';',
                    '！': '!',
                    '？': '?',
                    '（': '(',
                    '）': ')',
                    '：': ':',
                    '‘': "'",
                    '’': "'",
                    '“': '"',
                    '”': '"',
                    '【': '[',
                    '】': ']',
                    '｛': '{',
                    '｝': '}'
                }[match] || match))
            },
            {
                label: '全角转半角',
                run: (text: string) => text.replace(/[\u2000-\u200b\u202f\u205f\u3000\uff00-\uffef]/g, (char) => {
                    const code = char.charCodeAt(0);
                    if ((code >= 0x2000 && code <= 0x200B) || code === 0x202F || code === 0x205F || code === 0x3000) {
                        return ' ';
                    }
                    if (code >= 0xFF01 && code <= 0xFF5E) {
                        return String.fromCharCode(code - 0xFEE0);
                    }
                    if (code >= 0xFF10 && code <= 0xFF19) {
                        return String.fromCharCode(code - 0xFEE0);
                    }
                    return char;
                })
            },
            {
                label: '半角转全角',
                run: (text: string) => this.convertHalfWidthText(text)
            },
            {
                label: (this.i18n.blockOperations as any).autoLink,
                apply: (range: Range) => {
                    const text = range.toString();
                    const urlRegex = /(?<![\[\(])(https?:\/\/[^\s\u4e00-\u9fa5<">]+)(?![\]\)])/g;
                    if (!urlRegex.test(text)) return false;

                    const html = text.replace(urlRegex, '<span data-type="a" data-href="$1">$1</span>');
                    const fragment = document.createRange().createContextualFragment(html);
                    range.deleteContents();
                    range.insertNode(fragment);
                    return true;
                }
            }
        ];

        const submenu = ops.map((op) => ({
            label: op.label,
            click: () => {
                const ok = op.apply ? op.apply(range) : this.transformSelectedText(range, op.run);
                if (ok && protyle?.wysiwyg?.element) {
                    this.saveViaTransaction(protyle.wysiwyg.element);
                }
                showMessage(ok ? `已处理: ${op.label}` : `未修改: ${op.label}`);
            }
        }));

        // 添加“复制为富文本”功能：将所选片段的富文本 HTML 复制到剪贴板
        submenu.push({
            label: '复制为富文本',
            click: async () => {
                try {
                    const fragment = range.cloneContents();
                    const wrapper = document.createElement('div');
                    wrapper.appendChild(fragment);

                    // 处理常见的语义样式：strong, em(斜体), u(下划线), s/del(删除线), sup, sub
                    const parser = new DOMParser();
                    const doc = parser.parseFromString(wrapper.innerHTML, 'text/html');
                    const mapping: { [key: string]: string } = {
                        'strong': 'strong',
                        'em': 'em',
                        'italic': 'em',
                        'u': 'u',
                        'del': 's',
                        's': 's',
                        'strike': 's',
                        'sup': 'sup',
                        'sub': 'sub'
                    };

                    Object.keys(mapping).forEach(key => {
                        const tag = mapping[key];
                        const spans = doc.querySelectorAll(`span[data-type*="${key}"]`);
                        spans.forEach(span => {
                            const el = doc.createElement(tag);
                            for (let i = 0; i < span.attributes.length; i++) {
                                const attr = span.attributes[i];
                                if (attr.name === 'data-type') continue;
                                el.setAttribute(attr.name, attr.value);
                            }
                            // 为 sup/sub 添加兼容性内联样式，便于在 Word 中显示
                            if (tag === 'sup') {
                                el.setAttribute('style', (el.getAttribute('style') || '') + 'vertical-align: super; font-size: smaller;');
                            } else if (tag === 'sub') {
                                el.setAttribute('style', (el.getAttribute('style') || '') + 'vertical-align: sub; font-size: smaller;');
                            }
                            el.innerHTML = span.innerHTML;
                            span.parentNode?.replaceChild(el, span);
                        });
                    });

                    // 移除颜色相关样式，但保留下划线、删除线、斜体、上下标等样式
                    function filterStyle(styleStr: string): string {
                        if (!styleStr) return '';
                        return styleStr
                            .split(';')
                            .map(s => s.trim())
                            .filter(s => s)
                            .filter(decl => {
                                const prop = decl.split(':')[0].trim().toLowerCase();
                                // 去除与颜色/背景相关的声明以及使用 b3 变量的声明
                                if (prop.includes('color') || prop.includes('background') || prop === 'fill' || prop === 'stroke') return false;
                                if (decl.includes('var(--b3-')) return false;
                                return true;
                            })
                            .join('; ');
                    }

                    const styledEls = doc.querySelectorAll('[style]');
                    styledEls.forEach(el => {
                        const s = el.getAttribute('style') || '';
                        const filtered = filterStyle(s);
                        if (filtered !== s) {
                            if (filtered) el.setAttribute('style', filtered);
                            else el.removeAttribute('style');
                        }
                    });

                    const finalHtml = doc.body.innerHTML;
                    if (finalHtml.trim()) {
                        await navigator.clipboard.write([
                            new ClipboardItem({
                                'text/html': new Blob([finalHtml], { type: 'text/html' })
                            })
                        ]);
                        showMessage('已复制为富文本');
                    } else {
                        showMessage('没有可复制的富文本内容');
                    }
                } catch (err) {
                    console.error('复制为富文本失败', err);
                    showMessage('复制为富文本失败');
                }
            }
        });

        menu.addItem({
            icon: 'iconPaste',
            label: '文本处理',
            submenu
        });
    }

    private adjustMarkdownHeadingLevels(text: string, targetMaxLevel: number): string {
        const lines = text.split(/\r?\n/);

        // Find current max level (minimum number of #)
        let currentMaxLevel = Infinity;
        const headingRegex = /^(#+)\s/;

        for (const line of lines) {
            const match = line.match(headingRegex);
            if (match) {
                const level = match[1].length;
                if (level < currentMaxLevel) {
                    currentMaxLevel = level;
                }
            }
        }

        if (currentMaxLevel === Infinity) {
            return text;
        }

        const diff = targetMaxLevel - currentMaxLevel;
        if (diff === 0) return text;

        return lines.map(line => {
            const match = line.match(headingRegex);
            if (match) {
                const level = match[1].length;
                const newLevel = Math.max(1, Math.min(6, level + diff));
                return '#'.repeat(newLevel) + ' ' + line.substring(match[0].length);
            }
            return line;
        }).join('\n');
    }

    private convertMarkdownHeadingsToBold(text: string): string {
        return text.split(/\r?\n/).map(line => {
            const match = line.match(/^#{1,6}[\t ]+(.+)$/);
            if (!match) return line;

            // Markdown 闭合式标题末尾的 # 只有在前面存在空格时才是标记，避免破坏 “C#”。
            const headingText = match[1].replace(/[\t ]+#+[\t ]*$/, '').trim();
            if (/^(?:\*\*[^\n]+\*\*|__[^\n]+__)$/.test(headingText)) {
                return headingText;
            }
            return `**${headingText}**`;
        }).join('\n');
    }

    private captureNativeOfficeMathPaste(event: ClipboardEvent) {
        const html = event.clipboardData?.getData("text/html") || "";
        if (!OFFICE_MATH_HTML.test(html)) {
            this.nativeOfficeMathPaste = undefined;
            return;
        }
        this.nativeOfficeMathPaste = {
            html,
            capturedAt: Date.now(),
        };
    }

    private takeNativeOfficeMathPaste(textPlain: string): string {
        const captured = this.nativeOfficeMathPaste;
        this.nativeOfficeMathPaste = undefined;
        const capturedHTML = captured && Date.now() - captured.capturedAt < 5000 ? captured.html : "";
        // ClipboardEvent 中的 HTML 可能已被 Chromium 清理，桌面端直接读取 Windows 原生 HTML Format。
        return readNativeOfficeMathHTML(textPlain, capturedHTML);
    }

    private eventBusPaste(event: any) {
        let text = event.detail.textPlain;
        let html = event.detail.textHTML;
        let siyuan = event.detail.siyuanHTML;
        let files = event.detail.files;

        const nativeOfficeMathHTML = this.takeNativeOfficeMathPaste(text);
        const officeMath = nativeOfficeMathHTML ? extractWordMath(nativeOfficeMathHTML, {
            inlineAll: this.data[STORAGE_NAME].inlineLatex,
        }) : null;
        // 不保留颜色时由思源本体处理原始 OMML；保留颜色时使用占位符合并公式和普通富文本。
        if (nativeOfficeMathHTML && !this.data[STORAGE_NAME].preserveOfficeColors) {
            return;
        }
        if (nativeOfficeMathHTML && !officeMath) {
            return;
        }
        if (officeMath) {
            html = officeMath.html;
            // Office 还可能提供公式预览图片，转换为可编辑公式后不再上传这些回退文件。
            files = [];
        }

        // 剪贴板只有文件（如截图、复制的文件）且没有文本内容时，交给思源默认处理。
        // 自 siyuan-note/siyuan@5a9761f 起，插件 resolve 的返回值被当作完整剪贴板载荷，
        // 未返回的字段（如 files）会被清空，导致截图无法粘贴。
        const hasFiles = !!files && files.length > 0;
        if (hasFiles && !text && !html && !siyuan) {
            return;
        }

        const processedOps: string[] = [];
        let lastText = text;
        let lastHtml = html;
        let lastSiyuan = siyuan;

        const checkChange = (label: string, type?: "text" | "html" | "siyuan" | ("text" | "html" | "siyuan")[]) => {
            let changed = false;
            if (Array.isArray(type)) {
                changed = type.some(item => {
                    if (item === "text") return text !== lastText;
                    if (item === "html") return html !== lastHtml;
                    if (item === "siyuan") return siyuan !== lastSiyuan;
                    return false;
                });
            } else if (type === "text") {
                changed = text !== lastText;
            } else if (type === "html") {
                changed = html !== lastHtml;
            } else if (type === "siyuan") {
                changed = siyuan !== lastSiyuan;
            } else {
                changed = text !== lastText || html !== lastHtml || siyuan !== lastSiyuan;
            }

            if (changed) {
                processedOps.push(label);
                lastText = text;
                lastHtml = html;
                lastSiyuan = siyuan;
            }
        };

        // console.log(event.detail);
        if (this.data[STORAGE_NAME].LaTeXConversion && !siyuan) {
            const originalText = text;
            text = convertLatexMath(text, {
                inlineAll: this.data[STORAGE_NAME].inlineLatex,
            });
            if (text !== originalText) {
                // 丢弃原剪贴板中的富文本，让思源走纯 Markdown 粘贴分支。
                // 使用 <pre> 强制解析会被思源识别为代码粘贴，该分支不会立即渲染公式，
                // 因而公式只能在刷新文档后显示。
                html = "";
            }
            checkChange((this.i18n.pasteOptions as any).LaTeXConversion, ["text", "html"]);
        }
        if (this.data[STORAGE_NAME].removeNewlines && !siyuan) {
            text = text.replace(/\n(?=[a-zA-Z])/g, ' ').replace(/\n/g, ''); // 去除换行，如果换行后是英文单词开头则加空格
            // html 把br和\n替换为空字符
            html = html.replace(/<br>/g, ''); // 去除换行
            // html 把p标签的内容都合并为一个
            html = html.replace(/<\/p><p[^>]*>/g, ''); // 合并p标签内容
            checkChange((this.i18n.pasteOptions as any).removeNewlines, ["text", "html"]);
        }
        if (this.data[STORAGE_NAME].removeSpaces && !siyuan) {
            // Skip block reference patterns ((id 'text')), asset references <<assets/xxx "xxxx">>, 
            // and other special patterns
            if (text.match(/\(\([0-9]{14}-[a-zA-Z0-9]{7}\s+'[^']+'\)\)/) ||
                text.match(/<<\s*assets\/[^>]*\s+"[^"]*"\s*>>/) ||
                text.match(/\{\{\s*select\s+[^\}]+\}\}/)) {
                // Don't process spaces for special references
            } else {
                // Remove spaces but preserve newline characters
                text = text.replace(/[^\S\n]/g, ''); // Removes all whitespace except newlines
            }
            // html = html.replace(/\s/g, ''); // 去除空格
            checkChange((this.i18n.pasteOptions as any).removeSpaces, "text");
        }
        if (this.data[STORAGE_NAME].removeEmptyLines && !siyuan) {
            text = text.replace(/^\s*[\r\n]/gm, ''); // 去除空行
            html = html.replace(/<\/p><p[^>]*>/g, '</br>'); // 合并p标签内容
            checkChange((this.i18n.pasteOptions as any).removeEmptyLines, ["text", "html"]);
        }
        if (this.data[STORAGE_NAME].addEmptyLines && !siyuan) {
            text = text.replace(/([^\n])\n([^\n])/g, '$1\n\n$2'); // 添加空行，只匹配只有一个换行的
            html = html.replace(/(<br>)(?!<br>)/g, '$1<br>'); // 添加空行，只匹配只有一个<br>的
            checkChange((this.i18n.pasteOptions as any).addEmptyLines, ["text", "html"]);
        }
        if (this.data[STORAGE_NAME].pptList && !siyuan) {
            // text = text.replace(/(^|\n)[✨✅⭐️💡⚡️•○▪▫◆◇►▻❖✦✴✿❀⚪■☐🔲][\s]*/g, '$1- ');// 富文本列表符号转markdown列表
            // html = html.replace(/(^|\n)[✨✅⭐️💡⚡️•○▪▫◆◇►▻❖✦✴✿❀⚪■☐🔲][\s]*/g, '$1- ');// 富文本列表符号转markdown列表
            // 替换<span style='mso-special-format:bullet;font-family:Wingdings'>l</span>为-
            // console.log(html);
            html = convertOfficeListToHtml(html);
            checkChange((this.i18n.pasteOptions as any).convertList, "html");
        }
        if (this.data[STORAGE_NAME].removeSuperscript && !siyuan) {
            // text = text.replace(/\^([^\s^]+)(?=\s|$)/g, ''); // Remove superscript markers
            html = html.replace(/<sup[^>]*>.*?<\/sup>/g, ''); // Remove HTML superscript tags with any attributes
            checkChange((this.i18n.pasteOptions as any).removeSuperscript, "html");
        }
        if (this.data[STORAGE_NAME].removeLinks && !siyuan) {
            text = text.replace(/\[([^\]]+)\]\([^\)]+\)/g, '$1'); // Remove markdown links
            html = html.replace(/<a[^>]*>(.*?)<\/a>/g, '$1'); // Remove HTML links
            checkChange((this.i18n.pasteOptions as any).removeLinks, ["text", "html"]);
        }
        if (this.data[STORAGE_NAME].removeBold && !siyuan) {
            text = stripBoldFromMarkdown(text);
            html = stripBoldFromHtml(html);
            checkChange((this.i18n.pasteOptions as any).removeBold, ["text", "html"]);
        }
        if (this.data[STORAGE_NAME].removeItalic && !siyuan) {
            text = stripItalicFromMarkdown(text);
            html = stripItalicFromHtml(html);
            checkChange((this.i18n.pasteOptions as any).removeItalic, ["text", "html"]);
        }
        if (this.data[STORAGE_NAME].autoLink) {
            const urlRegex = /(?<![\[\(])(https?:\/\/[^\s\u4e00-\u9fa5<">]+)(?![\]\)])/g;
            text = text.replace(urlRegex, '[$1]($1)');
            
            const htmlUrlRegex = /<[^>]+>|(?<![\[\(])(https?:\/\/[^\s\u4e00-\u9fa5<">]+)(?![\]\)])/g;
            const replaceWithSpan = (match: string, url: string) => url ? `<span data-type="a" data-href="${url}">${url}</span>` : match;
            siyuan = siyuan.replace(htmlUrlRegex, replaceWithSpan);
            html = html.replace(htmlUrlRegex, replaceWithSpan);
            checkChange((this.i18n.pasteOptions as any).autoLink, ["text", "html", "siyuan"]);
        }

        if (this.data[STORAGE_NAME].fullWidthToHalfWidth) {
            // Convert full-width characters to half-width
            function toHalfWidth(str: string): string {
                return str.replace(/[\u2000-\u200b\u202f\u205f\u3000\uff00-\uffef]/g, function (char) {
                    const code = char.charCodeAt(0);
                    // Full-width space and other space characters -> half-width space (U+0020)
                    if (code >= 0x2000 && code <= 0x200B || code === 0x202F || code === 0x205F || code === 0x3000) {
                        return ' ';
                    }
                    // Full-width characters (U+FF01 to U+FF5E) -> half-width (U+0021 to U+007E)
                    if (code >= 0xFF01 && code <= 0xFF5E) {
                        return String.fromCharCode(code - 0xFEE0);
                    }
                    // Full-width digits (U+FF10 to U+FF19) -> half-width (U+0030 to U+0039)
                    if (code >= 0xFF10 && code <= 0xFF19) {
                        return String.fromCharCode(code - 0xFEE0);
                    }
                    return char;
                });
            }
            text = toHalfWidth(text);
            html = toHalfWidth(html);
            siyuan = toHalfWidth(siyuan);
            checkChange((this.i18n.pasteOptions as any).fullWidthToHalfWidth, ["text", "html", "siyuan"]);
        }

        // Office 和其他来源的富文本颜色可分别控制。
        const isOfficeRichText = isOfficeHTML(html, officeMath);
        const preserveRichTextColors = isOfficeRichText
            ? this.data[STORAGE_NAME].preserveOfficeColors
            : this.data[STORAGE_NAME].preserveOtherColors;
        // 思源内部复制（含行内样式）自带 siyuanHTML，交给思源原样粘贴，
        // 不走外部富文本的颜色保留流程，否则行内颜色 span 会被错误改写成链接。
        if (preserveRichTextColors && !siyuan) {

            // 如果html包含id="20250313235736-ywdz6cn" （时间+随机字母），updated="20250313235747"（14位数字），则不继续替换下面内容
            if (!html.match(/id="\d{14}-[a-z0-9]{7}" updated="\d{14}"/)) {
                // 非 Office 网页复制时，浏览器经常把页面容器的灰色/白色背景作为计算样式
                // 写入整个选区。它不是用户主动设置的高亮，不应进入思源文本样式。
                function isNeutralBackgroundColor(value: string): boolean {
                    const normalized = value.trim().toLowerCase();
                    if (['transparent', 'none', 'initial', 'inherit', 'unset', 'white', 'black', 'whitesmoke', 'snow', 'gray', 'grey'].includes(normalized)) {
                        return true;
                    }

                    let red: number;
                    let green: number;
                    let blue: number;
                    let alpha = 1;

                    const hexMatch = normalized.match(/^#([0-9a-f]{3,8})$/i);
                    if (hexMatch) {
                        const hex = hexMatch[1];
                        if (hex.length === 3 || hex.length === 4) {
                            red = parseInt(hex[0] + hex[0], 16);
                            green = parseInt(hex[1] + hex[1], 16);
                            blue = parseInt(hex[2] + hex[2], 16);
                            if (hex.length === 4) alpha = parseInt(hex[3] + hex[3], 16) / 255;
                        } else if (hex.length === 6 || hex.length === 8) {
                            red = parseInt(hex.slice(0, 2), 16);
                            green = parseInt(hex.slice(2, 4), 16);
                            blue = parseInt(hex.slice(4, 6), 16);
                            if (hex.length === 8) alpha = parseInt(hex.slice(6, 8), 16) / 255;
                        } else {
                            return false;
                        }
                    } else {
                        const rgbMatch = normalized.match(/^rgba?\((.*)\)$/i);
                        if (!rgbMatch) return false;

                        const parts = rgbMatch[1].replace('/', ' ').split(/[,\s]+/).filter(Boolean);
                        if (parts.length < 3) return false;

                        const toChannel = (part: string) => part.endsWith('%')
                            ? parseFloat(part) * 2.55
                            : parseFloat(part);
                        red = toChannel(parts[0]);
                        green = toChannel(parts[1]);
                        blue = toChannel(parts[2]);
                        if (parts[3] !== undefined) {
                            alpha = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
                        }
                    }

                    if (![red, green, blue, alpha].every(Number.isFinite)) return false;
                    if (alpha === 0) return true;

                    // 通道差很小的颜色属于白、灰、黑等中性色，通常是网页本身的底色。
                    return Math.max(red, green, blue) - Math.min(red, green, blue) <= 12;
                }

                // 将颜色暂存为链接，绕过 HTML2BlockDOM 对 span 行内颜色的清理。
                function color2link(html) {
                    const parser = new DOMParser();
                    const doc = parser.parseFromString(html, 'text/html');

                    // 找到所有具有 style 属性的 span 元素
                    const spans = doc.querySelectorAll('span[style]');

                    spans.forEach(span => {
                        // 检查文本内容是否只有一个空格
                        const textContent = span.textContent;
                        if (textContent === ' ') {
                            // 如果只有一个空格，跳过这个 span
                            return;
                        }

                        const style = span.getAttribute('style') || '';
                        const colorMatch = style.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
                        const bgColorMatch = style.match(/(?:^|;)\s*background-color\s*:\s*([^;]+)/i)
                            || style.match(/(?:^|;)\s*background\s*:\s*([^;]+)/i);
                        const rawBackgroundColor = bgColorMatch?.[1]?.trim().split(';')[0];
                        let backgroundColor: string | undefined;
                        if (rawBackgroundColor) {
                            const hex = rawBackgroundColor.match(/#([0-9a-f]{3,8})\b/i);
                            const funcColor = rawBackgroundColor.match(/rgba?\([^)]+\)|hsla?\([^)]+\)/i);
                            const firstWord = rawBackgroundColor.split(/\s+/)[0];
                            backgroundColor = hex ? hex[0] : (funcColor ? funcColor[0] : firstWord);
                        }
                        const hasSemanticHighlight = !!span.closest('mark')
                            || /(?:^|\s)(?:mark|highlight)(?:\s|$)/i.test(span.getAttribute('data-type') || '')
                            || /(?:^|[-_\s])highlight(?:[-_\s]|$)/i.test(span.getAttribute('class') || '');
                        const keepBackgroundColor = !!backgroundColor && (
                            isOfficeRichText
                            || hasSemanticHighlight
                            || !isNeutralBackgroundColor(backgroundColor)
                        );

                        if (colorMatch || keepBackgroundColor) {
                            // 创建 <a> 元素
                            const a = doc.createElement('a');
                            let temporaryStyle = '';

                            if (colorMatch) {
                                let color = colorMatch[1].trim();
                                color = color.split(';')[0]; // 清理颜色值
                                temporaryStyle += `color:${color};`;
                            }

                            if (keepBackgroundColor) {
                                temporaryStyle += `background-color:${backgroundColor};`;
                            }
                            a.setAttribute('href', temporaryStyle);

                            // 将 span 的所有子节点移动到 a 元素中
                            while (span.firstChild) {
                                a.appendChild(span.firstChild);
                            }

                            // 用 a 元素替换 span 元素
                            span.parentNode.replaceChild(a, span);
                        }
                    });

                    // 将修改后的 DOM 树序列化回 HTML 字符串
                    return doc.body.innerHTML;
                }





                html = color2link(html);

                // Remove language-specific spans
                html = html.replace(/<span lang="EN-US"><o:p>\s+<\/o:p><\/span>/g, '');
                // console.log(html);
                // Convert to BlockDOM using Lute
                // Convert to BlockDOM using Lute
                let lute = window.Lute.New();
                lute.SetSpellcheck(window.siyuan.config.editor.spellcheck);
                lute.SetProtyleMarkNetImg(true);
                lute.SetHTMLTag2TextMark(true); // HTMLTag2TextMark 设置是否打开 HTML 某些标签解析为 TextMark 节点支持。
                lute.SetTextMark(true);// TextMark 设置是否打开通用行级节点解析支持。
                lute.SetHeadingID(false);
                lute.SetYamlFrontMatter(false);
                lute.SetInlineMathAllowDigitAfterOpenMarker(true);
                lute.SetToC(false); // 设置是否打开“目录”支持。
                lute.SetIndentCodeBlock(false);
                lute.SetParagraphBeginningSpace(true);
                lute.SetSetext(true);
                lute.SetFootnotes(false);
                lute.SetLinkRef(true);
                lute.SetImgPathAllowSpace(true);
                lute.SetKramdownIAL(true);
                lute.SetTag(true);
                lute.SetSuperBlock(true);
                lute.SetMark(true);
                lute.SetSub(true);
                lute.SetSup(true);
                lute.SetProtyleWYSIWYG(true); // 这个开了可以防止错误解析，比如斜体有时候会识别为markdown文本，但是开启之后u会丢失a链接，遇到[，a链接会变为markdown格式
                lute.SetKramdownSpanIAL(true); // KramdownSpanIAL 设置是否打开 kramdown 行级内联属性列表支持。
                // lute.SetInlineUnderscore(true);
                lute.SetGFMStrikethrough(true);
                lute.SetGFMStrikethrough1(true);
                lute.SetSpin(true);

                let result = lute.HTML2BlockDOM(html);
                // 处理意外产生的`[[](bacground-color:xx)`和`[[](color:xx)`，改为<span data-type="a" href="xxx">[<span>标签

                result = result.replace(/\[(.*?)\]\(((?:background-color|color):.*?)\)/g,
                    '<span data-type="a" data-href="$2">$1<span>');

                // console.log(result)
                // Convert the color links back to styled spans using DOM parser

                function processColorLinks(html) {
                    const parser = new DOMParser();
                    const doc = parser.parseFromString(html, 'text/html');


                    // 创建带有指定样式和类型的 span 元素
                    function createSpan(text, types, style) {
                        const span = document.createElement('span');
                        const uniqueTypes = Array.from(new Set(types)); // 再次确保去重
                        if (uniqueTypes.length > 0) {
                            span.setAttribute('data-type', uniqueTypes.join(' '));
                        }
                        if (style) {
                            span.setAttribute('style', style);
                        }
                        span.textContent = text;
                        return span;
                    }

                    // 平铺嵌套结构并合并样式
                    function flattenFormatting(element, inheritedTypes = [], inheritedStyle = '') {
                        const fragment = document.createDocumentFragment();
                        const elementTypes = (element.getAttribute('data-type') || '').split(' ').filter(Boolean);
                        const currentTypes = Array.from(new Set([...inheritedTypes, ...elementTypes])); // 去重
                        const currentStyle = element.getAttribute('style') || inheritedStyle;

                        Array.from(element.childNodes).forEach(node => {
                            if (node.nodeType === Node.TEXT_NODE && node.textContent.trim() !== '') {
                                const span = createSpan(node.textContent, currentTypes, currentStyle);
                                fragment.appendChild(span);
                            } else if (node.nodeType === Node.ELEMENT_NODE) {
                                const tag = node.tagName.toLowerCase();
                                if (['span', 'strong', 'em', 'u', 'b', 'i', 'sup', 'sub', 'mark', 's'].includes(tag)) {
                                    const nestedFragment = flattenFormatting(node, currentTypes, currentStyle);
                                    fragment.appendChild(nestedFragment);
                                } else {
                                    fragment.appendChild(node.cloneNode(true));
                                }
                            }
                        });

                        return fragment;
                    }

                    // 处理 color link
                    function handleColorLink(link) {
                        const href = link.getAttribute('data-href'); // 提取颜色值
                        const colorStyle = href; // 例如 "color:red;"
                        const style = link.getAttribute('style') || '';
                        const combinedStyle = `${style} ${colorStyle}`.trim();

                        // 获取原始 data-type，去掉 'a'
                        const originalDataType = link.getAttribute('data-type') || '';
                        const dataTypes = originalDataType.split(' ').filter(type => type !== 'a' && type !== '');

                        // 创建新 span，保留非 'a' 的 data-type
                        const span = document.createElement('span');
                        if (dataTypes.length > 0) {
                            span.setAttribute('data-type', dataTypes.join(' '));
                        }
                        span.setAttribute('style', combinedStyle);

                        // 移动子节点到新 span
                        while (link.firstChild) {
                            span.appendChild(link.firstChild);
                        }

                        // 替换原始 link
                        link.parentNode.replaceChild(span, link);

                        // 平铺嵌套样式
                        const fragment = flattenFormatting(span);
                        span.parentNode.insertBefore(fragment, span);
                        span.parentNode.removeChild(span);
                    }

                    // 处理所有带有 data-type="a" 的 span
                    const formattedLinks = doc.querySelectorAll('span[data-type*="a"][data-href^="color:"], span[data-type*="a"][data-href^="background-color:"]');
                    formattedLinks.forEach(link => {
                        const dataType = link.getAttribute('data-type') || '';
                        if (dataType.split(' ').includes('a')) {
                            handleColorLink(link);
                        }
                    });

                    // 处理带有 color: 或 background-color: 的 span
                    const colorLinks = doc.querySelectorAll('span[data-href^="color:"], span[data-href^="background-color:"]');
                    colorLinks.forEach(link => {
                        const dataType = link.getAttribute('data-type') || '';
                        if (dataType.split(' ').includes('a')) {
                            handleColorLink(link);
                        }
                    });

                    // 处理带有 color: 或 background-color: 的 a 元素
                    const aColorLinks = doc.querySelectorAll('a[data-href^="color:"], a[data-href^="background-color:"]');
                    aColorLinks.forEach(link => {
                        handleColorLink(link);
                    });

                    // 平铺所有剩余的嵌套样式
                    const allSpans = doc.querySelectorAll('span');
                    allSpans.forEach(span => {
                        if (span.querySelector('span, strong, em, u, b, i')) {
                            const fragment = flattenFormatting(span);
                            span.parentNode.insertBefore(fragment, span);
                            span.parentNode.removeChild(span);
                        }
                    });

                    //修复$不能添加颜色： span[data-type]有"backslash"，改为span[data-type]="text"
                    const backslashSpans = doc.querySelectorAll("span[data-type*='backslash']");
                    backslashSpans.forEach(span => {
                        const dataType = span.getAttribute('data-type').replace(/backslash/g, 'text');
                        span.setAttribute('data-type', dataType);
                    });

                    return doc.body.innerHTML;
                }

                console.log(result);
                result = processColorLinks(result);
                if (officeMath) {
                    result = restoreOfficeMathBlockDOM(
                        result,
                        officeMath.formulas,
                        lute,
                        this.data[STORAGE_NAME].inlineLatex,
                    );
                }
                console.log(result);
                siyuan = result;
                // html = null;

            }
            const preserveColorsLabel = isOfficeRichText
                ? (this.i18n.pasteOptions as any).preserveOfficeColors
                : (this.i18n.pasteOptions as any).preserveOtherColors;
            checkChange(preserveColorsLabel, "siyuan");
        }

        // 未实际修改剪贴板时交给思源默认处理，保留本体预先读取的 Office 公式等原生数据。
        if (processedOps.length === 0) {
            return;
        }

        // 插件实际修改内容时才接管粘贴；调用 preventDefault 后必须调用 resolve。
        event.preventDefault();
        event.detail.resolve({
            textPlain: text,
            textHTML: html,
            siyuanHTML: siyuan,
            // 思源将返回值当作完整剪贴板载荷，必须回传 files，否则文件/图片会被清空
            files: files ?? []
        });

        if (processedOps.length > 0) {
            pushMsg(`siyuan-plugin-text-process: ${processedOps.join(', ')}`);
        }
    }

    private addMenu(rect?: DOMRect) {
        const menu = new Menu("pasteProcess", () => { });
        menu.addItem({
            icon: this.data[STORAGE_NAME].LaTeXConversion ? "iconSelect" : "iconClose",
            label: this.i18n.pasteOptions.LaTeXConversion,
            click: (detail, event) => {
                this.toggleOption("LaTeXConversion", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].inlineLatex ? "iconSelect" : "iconClose",  // Add menu item for inlineLatex
            label: this.i18n.settings.inlineLatex.title,
            click: (detail, event) => {
                this.toggleOption("inlineLatex", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].pptList ? "iconSelect" : "iconClose",
            label: this.i18n.pasteOptions.convertList,
            click: async (detail, event) => {
                this.toggleOption("pptList", detail);
            }
        });
        // Office 与其他来源的富文本颜色分别控制
        menu.addItem({
            icon: this.data[STORAGE_NAME].preserveOfficeColors ? "iconSelect" : "iconClose",
            label: (this.i18n.pasteOptions as any).preserveOfficeColors,
            click: (detail, event) => {
                this.toggleOption("preserveOfficeColors", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].preserveOtherColors ? "iconSelect" : "iconClose",
            label: (this.i18n.pasteOptions as any).preserveOtherColors,
            click: (detail, event) => {
                this.toggleOption("preserveOtherColors", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].removeSuperscript ? "iconSelect" : "iconClose",
            label: this.i18n.pasteOptions.removeSuperscript,
            click: (detail, event) => {
                this.toggleOption("removeSuperscript", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].removeLinks ? "iconSelect" : "iconClose",
            label: this.i18n.pasteOptions.removeLinks,
            click: (detail, event) => {
                this.toggleOption("removeLinks", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].removeBold ? "iconSelect" : "iconClose",
            label: (this.i18n.pasteOptions as any).removeBold,
            click: (detail) => {
                this.toggleOption("removeBold", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].removeItalic ? "iconSelect" : "iconClose",
            label: (this.i18n.pasteOptions as any).removeItalic,
            click: (detail) => {
                this.toggleOption("removeItalic", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].autoLink ? "iconSelect" : "iconClose",
            label: (this.i18n.pasteOptions as any).autoLink,
            click: (detail) => {
                this.toggleOption("autoLink", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].removeNewlines ? "iconSelect" : "iconClose",
            label: this.i18n.pasteOptions.removeNewlines,
            click: (detail, event) => {
                this.toggleOption("removeNewlines", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].removeSpaces ? "iconSelect" : "iconClose",
            label: this.i18n.pasteOptions.removeSpaces,
            click: (detail, event) => {
                this.toggleOption("removeSpaces", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].removeEmptyLines ? "iconSelect" : "iconClose",
            label: this.i18n.pasteOptions.removeEmptyLines,
            click: (detail, event) => {
                this.toggleOption("removeEmptyLines", detail);
            }
        });
        menu.addItem({
            icon: this.data[STORAGE_NAME].addEmptyLines ? "iconSelect" : "iconClose",
            label: this.i18n.pasteOptions.addEmptyLines,
            click: (detail, event) => {
                this.toggleOption("addEmptyLines", detail);
            }
        });



        menu.addItem({
            icon: this.data[STORAGE_NAME].fullWidthToHalfWidth ? "iconSelect" : "iconClose",
            label: this.i18n.pasteOptions.fullWidthToHalfWidth,
            click: (detail, event) => {
                this.toggleOption("fullWidthToHalfWidth", detail);
            }
        });

        if (this.isMobile) {
            menu.fullscreen();
        } else {
            menu.open({
                x: rect.right,
                y: rect.bottom,
                isLeft: true,
            });
        }
    }

    private toggleOption(option: string, detail: any) {
        this.data[STORAGE_NAME][option] = !this.data[STORAGE_NAME][option];
        this.saveData(STORAGE_NAME, this.data[STORAGE_NAME]);
        const useElement = detail.querySelector("use");
        if (this.data[STORAGE_NAME][option]) {
            useElement.setAttribute("xlink:href", "#iconSelect");
        } else {
            useElement.setAttribute("xlink:href", "#iconClose");
        }
        this.updateTopBarBackground();
    }

    private updateTopBarBackground() {
        const hasActiveOption = Object.values(this.data[STORAGE_NAME]).some(value => value === true);
        this.topBarElement.style.backgroundColor = hasActiveOption ? "var(--b3-toolbar-hover)" : "";
    }

    private removeBlockSpaces(blockHTML: string): string {
        return blockHTML
            .replace(/([^\x00-\xff])\s+([^\x00-\xff])/g, '$1$2')
            .replace(/\s+/g, ' ');
    }

    private removeBlockNewlines(blockHTML: string): string {
        return blockHTML
            .replace(/<br\s*\/?>(?=[a-zA-Z])/g, ' ')
            .replace(/<br\s*\/?>/g, '')
            .replace(/<\/p>\s*<p[^>]*>/g, '')
            .replace(/\n(?=[a-zA-Z])/g, ' ')
            .replace(/\n/g, '');
    }

    private removeBlockNewlinesAndSpaces(blockHTML: string): string {
        const container = document.createElement('div');
        container.innerHTML = blockHTML;
        const blockElement = container.firstElementChild;
        if (!blockElement) return blockHTML;

        blockElement.querySelectorAll('br').forEach(br => {
            br.replaceWith(document.createTextNode('\n'));
        });

        const walker = document.createTreeWalker(blockElement, NodeFilter.SHOW_TEXT);
        const textNodes: Text[] = [];
        while (walker.nextNode()) {
            textNodes.push(walker.currentNode as Text);
        }
        const originalValues = textNodes.map(node => node.nodeValue || '');
        const whitespacePattern = /[\s\u00a0\u200b\u202f\u3000]+/g;

        const findPreviousCharacter = (nodeIndex: number, offset: number): string => {
            for (let index = nodeIndex; index >= 0; index--) {
                const value = originalValues[index];
                const end = index === nodeIndex ? offset : value.length;
                const characters = value.slice(0, end).match(/[^\s\u00a0\u200b\u202f\u3000]/g);
                if (characters?.length) return characters[characters.length - 1];
            }
            return '';
        };

        const findNextCharacter = (nodeIndex: number, offset: number): string => {
            for (let index = nodeIndex; index < originalValues.length; index++) {
                const value = originalValues[index];
                const start = index === nodeIndex ? offset : 0;
                const character = value.slice(start).match(/[^\s\u00a0\u200b\u202f\u3000]/)?.[0];
                if (character) return character;
            }
            return '';
        };

        textNodes.forEach((node, nodeIndex) => {
            node.nodeValue = originalValues[nodeIndex].replace(whitespacePattern, (match, offset) => {
                const previousCharacter = findPreviousCharacter(nodeIndex, offset);
                const nextCharacter = findNextCharacter(nodeIndex, offset + match.length);
                if (!previousCharacter || !nextCharacter) return '';

                const isPreviousChinese = /[^\x00-\xff]/.test(previousCharacter);
                const isNextChinese = /[^\x00-\xff]/.test(nextCharacter);
                return isPreviousChinese && isNextChinese ? '' : ' ';
            });
        });

        return blockElement.outerHTML;
    }

    private async handleBlockMenu({ detail }) {
        let menu = detail.menu;
        const menuItems = [];
        const hasListSelection = detail.blockElements?.some(
            block => block.dataset.type === "NodeList" || block.dataset.type === "NodeListItem"
        );

        if (detail.blockElements.some(block => block.dataset.type === "NodeList")) {
            menuItems.push({
                label: this.i18n.blockOperations.copyFirstLevelMarkdown,
                click: async () => {
                    try {
                        let allFirstLevelItems = [];
                        for (const block of detail.blockElements) {
                            if (block.dataset.type === "NodeList") {
                                const blockId = block.dataset.nodeId;
                                const rootList = document.querySelector(`[data-node-id="${blockId}"]`);
                                const isOrdered = rootList.getAttribute('data-subtype') === 'o';
                                const isTaskList = rootList.getAttribute('data-subtype') === 't';

                                const firstLevelItems = Array.from(rootList.querySelectorAll(':scope > .li'))
                                    .map((li, index) => {
                                        const text = li.querySelector('.p')?.textContent?.trim() || '';
                                        if (isOrdered) {
                                            return `${index + 1}. ${text}`;
                                        } else if (isTaskList) {
                                            const checkbox = li.querySelector('input[type="checkbox"]') as HTMLInputElement;
                                            const checked = checkbox?.checked;
                                            const symbol = checked ? '- [x]' : '- [ ]';
                                            return `${symbol} ${text}`;
                                        } else {
                                            return `- ${text}`;
                                        }
                                    });
                                allFirstLevelItems.push(...firstLevelItems);
                            }
                        }
                        if (allFirstLevelItems.length > 0) {
                            const content = allFirstLevelItems.join('\n');
                            navigator.clipboard.writeText(content);
                            showMessage(this.i18n.messages.firstLevelCopied);
                        }
                    } catch (e) {
                        console.error('Error copying first level items:', e);
                    }
                }
            });
        }

        if (detail.blockElements && detail.blockElements.length === 1) {
            const block = detail.blockElements[0];

            if (block.dataset.type === "NodeList") {
                menuItems.push({
                    label: this.i18n.blockOperations.copyFirstLevel,
                    hotkey: "",
                    click: async () => {
                        try {
                            const blockId = block.dataset.nodeId;
                            const listprefix = this.settingUtils.get("copyFirstLevelSymbol");
                            const defaultSymbol = '■';

                            // Helper function to convert numbers to emoji digits
                            function numberToEmoji(num) {
                                const emojiDigits = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣'];
                                return num.toString().split('').map(d => emojiDigits[parseInt(d)]).join('');
                            }

                            // Get root list element
                            const rootList = document.querySelector(`[data-node-id="${blockId}"]`);
                            const isOrdered = rootList.getAttribute('data-subtype') === 'o';
                            const isTaskList = rootList.getAttribute('data-subtype') === 't';

                            // Get all top level list items
                            const firstLevelItems = Array.from(rootList.querySelectorAll(':scope > .li'))
                                .map((li, index) => {
                                    const textContent = li.querySelector('.p:nth-child(2)').textContent.trim();
                                    let prefix;

                                    if (isTaskList) {
                                        // Check if task is completed
                                        prefix = li.classList.contains('protyle-task--done') ? '✅' : '❌';
                                    } else if (isOrdered) {
                                        prefix = numberToEmoji(index + 1);
                                    } else {
                                        prefix = listprefix || defaultSymbol;
                                    }

                                    return `${prefix} ${textContent}`;
                                })
                                .join('\n');

                            if (firstLevelItems) {
                                navigator.clipboard.writeText(firstLevelItems);
                                showMessage(this.i18n.messages.firstLevelCopied);
                            }
                        } catch (e) {
                            console.error('Error extracting first level items:', e);
                        }
                    }
                });


            }
        }
        menuItems.push({
            label: this.i18n.blockOperations.copyMultiLevel,
            click: async () => {
                try {
                    const symbols = [...this.settingUtils.get("copyMultiLevelSymbol")].filter(char => char !== '️');
                    const headingSymbols = [...this.settingUtils.get("copyHeadingSymbol")].filter(char => char !== '️');
                    let allBlocksContent = [];

                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;

                        // 处理标题
                        if (block.dataset.type === "NodeHeading") {
                            const level = parseInt(Array.from(block.classList)
                                .find(c => c.match(/h[1-6]/))
                                .substring(1)) - 1;
                            const symbol = headingSymbols.length > 0 ?
                                headingSymbols[level % headingSymbols.length] :
                                '❤️';
                            allBlocksContent.push(`${symbol} ${block.textContent.trim()}`);
                        }
                        // 处理列表（包括 NodeList 和 NodeListItem）
                        else if (block.dataset.type === "NodeList" || block.dataset.type === "NodeListItem") {
                            function numberToEmoji(num) {
                                // ⓿ ❶、❷、❸、❹、❺、❻、❼、❽、❾、❿、⓫、⓬、⓭、⓮、⓯、⓰、⓱、⓲、⓳、⓴
                                const emojiDigits = ['⓿', '➊', '➋', '➌', '➍', '➎', '➏', '➐', '➑', '➒', '➓', '⓫', '⓬', '⓭', '⓮', '⓯', '⓰', '⓱', '⓲', '⓳', '⓴'];

                                if (num <= 20) {
                                    return emojiDigits[num];
                                } else {
                                    return num.toString().split('').map(d => emojiDigits[parseInt(d)]).join('');
                                }
                            }

                            function processListItem(item, rootElement, results = [], level = 0, counters = {}) {
                                const li = item.closest('.li') || item;
                                const parentList = li.parentElement.closest('.list');
                                const isOrdered = parentList?.getAttribute('data-subtype') === 'o';
                                const isTaskList = parentList?.getAttribute('data-subtype') === 't';

                                // 计算当前项的序号（仅对有序列表）
                                let symbol;
                                if (isTaskList) {
                                    const taskSymbols = [['✅', '⬜']];
                                    const levelSymbols = taskSymbols[level % taskSymbols.length];
                                    symbol = li.classList.contains('protyle-task--done') ? levelSymbols[0] : levelSymbols[1];
                                } else if (isOrdered) {
                                    // 为当前层级初始化计数器
                                    if (!counters[level]) counters[level] = 0;
                                    // 计算当前项在同级中的位置
                                    let sibling = li;
                                    counters[level] = 1;
                                    while (sibling.previousElementSibling) {
                                        counters[level]++;
                                        sibling = sibling.previousElementSibling;
                                    }
                                    symbol = numberToEmoji(counters[level]);
                                } else {
                                    symbol = symbols.length === 0 ? '■' : symbols[level % symbols.length];
                                }

                                const indentation = ' '.repeat(2 * Math.max(0, level));

                                // 处理当前项的文本内容
                                const pElements = li.querySelectorAll(':scope > .p');
                                if (pElements.length > 0) {
                                    Array.from(pElements).forEach((p, index) => {
                                        let textContent = p.textContent.trim().replace(/\u200B/g, '');
                                        if (textContent) {
                                            const itemSymbol = index === 0 ? symbol : ' ';
                                            results.push(`${indentation}${itemSymbol} ${textContent}`);
                                        }
                                    });
                                }

                                // 递归处理子列表
                                const subList = li.querySelector(':scope > .list');
                                if (subList) {
                                    const subItems = subList.querySelectorAll(':scope > .li');
                                    subItems.forEach(subItem => {
                                        processListItem(subItem, rootElement, results, level + 1, counters);
                                    });
                                }

                                return results;
                            }

                            let formattedList;
                            if (block.dataset.type === "NodeList") {
                                const listItems = document.querySelector(`[data-node-id="${blockId}"]`)
                                    .querySelectorAll(':scope > .li');
                                formattedList = [];
                                listItems.forEach(item => {
                                    processListItem(item, block, formattedList);
                                });
                            } else {
                                // 处理 NodeListItem，包括其所有子层级
                                formattedList = processListItem(block, block.closest('[data-type="NodeList"]') || block);
                            }

                            if (formattedList.length > 0) {
                                allBlocksContent.push(formattedList.join('\n'));
                            }
                        } else {
                            // 处理其他类型的块
                            const content = block.textContent.trim();
                            if (content) {
                                allBlocksContent.push(content);
                            }
                        }
                    }

                    if (allBlocksContent.length > 0) {
                        const finalContent = allBlocksContent.join('\n').replace(/\u200B/g, '');
                        navigator.clipboard.writeText(finalContent);
                        showMessage(this.i18n.messages.multiLevelCopied);
                    }
                } catch (e) {
                    console.error('Error copying content:', e);
                }
            }
        });
        // Only show merge option when multiple non-list blocks are selected
        if (detail.blockElements && detail.blockElements.length > 1 && !hasListSelection) {
            menuItems.push({
                label: this.i18n.blockOperations.mergeBlocks,
                click: async () => {
                    let protyle = detail.protyle;
                    try {
                        const firstBlockId = detail.blockElements[0].dataset.nodeId;
                        const firstBlockOldDom = detail.blockElements[0].outerHTML;
                        // Merge editable DOM fragments instead of plain text to keep links/styles.
                        const editableContents = detail.blockElements
                            .map(block => block.querySelector('[contenteditable="true"]') as HTMLElement | null)
                            .filter((el): el is HTMLElement => !!el)
                            .map(el => el.innerHTML);

                        const mergedContent = editableContents.join('<br>');

                        // Frontend update for first block
                        const firstBlock = detail.blockElements[0];
                        const editableDiv = firstBlock.querySelector('[contenteditable="true"]') as HTMLElement | null;
                        if (editableDiv) {
                            editableDiv.innerHTML = mergedContent;
                        }

                        const newFirstBlockDom = firstBlock.outerHTML;
                        await updateBlock('dom', newFirstBlockDom, firstBlockId);

                        // Remove other blocks from DOM
                        let doOperations: IOperation[] = [];
                        let undoOperations: IOperation[] = [];

                        // Store first block update
                        doOperations.push({
                            action: "update",
                            id: firstBlockId,
                            data: newFirstBlockDom
                        });
                        undoOperations.push({
                            action: "update",
                            id: firstBlockId,
                            data: firstBlockOldDom
                        });

                        // Remove other blocks
                        for (let i = 1; i < detail.blockElements.length; i++) {
                            const block = detail.blockElements[i];
                            const blockId = block.dataset.nodeId;
                            const blockOldDom = block.outerHTML;

                            // Frontend: remove block from DOM
                            block.remove();

                            // Add delete operation
                            doOperations.push({
                                action: "delete",
                                id: blockId,
                                data: null
                            });
                            undoOperations.push({
                                action: "insert",
                                id: blockId,
                                data: blockOldDom,
                                previousID: firstBlockId,
                                parentID: protyle.block.id
                            });
                        }

                        // Execute transaction
                        protyle.getInstance().transaction(doOperations, undoOperations);

                    } catch (e) {
                        console.error('Error merging blocks:', e);
                    }
                }
            });
        }

        if (!hasListSelection) {
            menuItems.push({
                icon: "",
                label: this.i18n.blockOperations.splitBlocks,
                click: async () => {
                    let protyle = detail.protyle;
                    try {
                        for (const block of detail.blockElements) {
                            const blockId = block.dataset.nodeId;
                            const content = (await getBlockKramdown(blockId)).kramdown;
                            const oldBlockDom = block.outerHTML;

                            if (content && content.length > 0) {
                                // Split content into lines
                                function cleanText(text) {
                                    return text
                                        .split('\n')
                                        .map(line => line.replace(/^[\s]*\{:[^}]*id="[^"]*"[^}]*\}/g, '').trim())
                                        .filter(line => line)
                                        .join('\n');
                                }

                                let contentClean = cleanText(content);
                                const lines = contentClean.split('\n');

                                if (lines.length > 1) {
                                    let doOperations: IOperation[] = [];
                                    let undoOperations: IOperation[] = [];

                                    // Update original block with first line
                                    const firstLine = lines[0];
                                    await updateBlock('markdown', firstLine, blockId);
                                    let lute = window.Lute.New();
                                    let newBlockDom = lute.Md2BlockDOM(firstLine);
                                    newBlockDom = newBlockDom.replace(/data-node-id="[^"]*"/, `data-node-id="${blockId}"`);

                                    doOperations.push({
                                        action: "update",
                                        id: blockId,
                                        data: newBlockDom
                                    });
                                    undoOperations.push({
                                        action: "update",
                                        id: blockId,
                                        data: oldBlockDom
                                    });

                                    // Insert remaining lines as new blocks
                                    let previousId = blockId;
                                    for (let i = 1; i < lines.length; i++) {
                                        if (lines[i].trim()) {
                                            // Generate new block DOM
                                            let newDom = lute.Md2BlockDOM(lines[i]);
                                            let newId = newDom.match(/data-node-id="([^"]*)"/)[1];

                                            // Insert the block directly in DOM
                                            // 🐛Fix(拆分块): 拆分块的时候transaction的insert和inserBlock API会冲突，想到了新方法，可以直接前端更新内容，后端更新慢，就让它后端慢慢更新吧
                                            const previousElement = protyle.wysiwyg.element.querySelector(`div[data-node-id="${previousId}"]`);
                                            if (previousElement) {
                                                const tempDiv = document.createElement('div');
                                                tempDiv.innerHTML = newDom;
                                                previousElement.after(tempDiv.firstChild);
                                            }

                                            // Add to transaction operations
                                            doOperations.push({
                                                action: "insert",
                                                id: newId,
                                                data: newDom,
                                                previousID: previousId,
                                                parentID: protyle.block.id
                                            });
                                            undoOperations.push({
                                                action: "delete",
                                                id: newId,
                                                data: null
                                            });

                                            previousId = newId;
                                        }
                                    }

                                    // Execute transaction after all blocks are inserted
                                    protyle.getInstance().transaction(doOperations, undoOperations);
                                }
                            }
                        }
                    } catch (e) {
                        console.error('Error splitting blocks:', e);
                    }
                }
            });
        }


        menuItems.push({
            icon: "",
            label: this.i18n.blockOperations.convertToMarkdownList,
            click: async () => {
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const content = (await getBlockKramdown(blockId)).kramdown;
                        const oldBlockDom = block.outerHTML;
                        if (content && content.length > 0) {
                            // Replace bullet points with markdown list syntax
                            const updatedContent = content.replace(/(^|\n)[✨✅⭐️💡⚡️•○▪▫◆◇►▻❖✦✴✿❀⚪■☐🔲][\s]*/g, '$1- ');
                            let lute = window.Lute.New();
                            let newBlockDom = lute.Md2BlockDOM(updatedContent)
                            // console.log(newBlockDom)
                            // 替换newBlockDom的data-node-id="xxx"为blockId
                            newBlockDom = newBlockDom.replace(/data-node-id="[^"]*"/, `data-node-id="${blockId}"`);
                            await updateBlock('markdown', updatedContent, blockId);
                            detail.protyle.getInstance().updateTransaction(blockId, newBlockDom, oldBlockDom);
                        }
                    }
                } catch (e) {
                    console.error('Error converting list:', e);
                }
            }
        });
        menuItems.push({
            label: this.i18n.blockOperations.removeSuperscript,
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            // Remove HTML superscript tags
                            const updatedContent = blockHTML.replace(/<span data-type="sup"[^>]*>.*?<\/span>/g, '');
                            await updateBlock('dom', updatedContent, blockId);
                            protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                        }
                    }
                } catch (e) {
                    console.error('Error removing superscript:', e);
                }
            }
        });

        menuItems.push({
            label: this.i18n.blockOperations.removeLinks,
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            // Remove span links while keeping text
                            const updatedContent = blockHTML.replace(/<span data-type="[^"]*a[^"]*"[^>]*>(.*?)<\/span>/g, '$1');
                            if (updatedContent !== blockHTML) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Error removing links:', e);
                }
            }
        });
        menuItems.push({
            label: (this.i18n.blockOperations as any).removeBold,
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            const updatedContent = stripInlineDataTypeFromSiyuanDom(blockHTML, "strong");
                            if (updatedContent !== blockHTML) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Error removing bold:', e);
                }
            }
        });
        menuItems.push({
            label: (this.i18n.blockOperations as any).removeItalic,
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            const updatedContent = stripInlineDataTypeFromSiyuanDom(blockHTML, "em");
                            if (updatedContent !== blockHTML) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Error removing italic:', e);
                }
            }
        });
        // Add new menu item for removing spaces
        menuItems.push({
            label: this.i18n.blockOperations.removeSpaces,
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            // Remove spaces between Chinese characters but keep other necessary spaces
                            const updatedContent = this.removeBlockSpaces(blockHTML);
                            if (updatedContent !== blockHTML) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Error removing spaces:', e);
                }
            }
        });
        // Add after the removeSpaces menu item in handleBlockMenu
        menuItems.push({
            label: this.i18n.blockOperations.removeNewlines,
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            const updatedContent = this.removeBlockNewlines(blockHTML);
                            if (updatedContent !== blockHTML) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Error removing newlines:', e);
                }
            }
        });

        menuItems.push({
            label: this.i18n.blockOperations.removeNewlinesAndSpaces,
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            const updatedContent = this.removeBlockNewlinesAndSpaces(blockHTML);
                            if (updatedContent !== blockHTML) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Error removing newlines and spaces:', e);
                }
            }
        });


        // Add new menu item for converting punctuation
        menuItems.push({
            label: "英文符号转中文符号",
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            // 匹配不在HTML标签内的英文符号
                            const regex = /(?<!<[^>]*)(['\"]|[.,;:!?()\[\]{}<>])(?![^<]*>)/g;

                            // 记录引号状态
                            let singleQuoteIsOpen = false;
                            let doubleQuoteIsOpen = false;

                            // 符号映射表
                            const symbolMap = {
                                ".": "。",
                                ",": "，",
                                ":": "：",
                                ";": "；",
                                "!": "！",
                                "?": "？",
                                "(": "（",
                                ")": "）",
                            };

                            // 替换符号
                            // First decode HTML entities
                            const decodedHTML = blockHTML.replace(/&quot;/g, '"')
                                .replace(/&amp;/g, "&");

                            let updatedContent = decodedHTML.replace(regex, (match) => {
                                // Keep decimal points in numbers (e.g. 7.28)
                                if (match === '.') {
                                    return '.';
                                }
                                if (match === "'") {
                                    singleQuoteIsOpen = !singleQuoteIsOpen;
                                    return singleQuoteIsOpen ? '\u2018' : '\u2019';
                                }
                                if (match === '"') {
                                    doubleQuoteIsOpen = !doubleQuoteIsOpen;
                                    return doubleQuoteIsOpen ? '“' : '”';
                                }
                                return symbolMap[match] || match;
                            });
                            // Convert non-decimal dots to Chinese full stop while preserving x.y patterns.
                            updatedContent = updatedContent.replace(/(?<!\d)\.(?!\d)/g, '。');
                            // updatedContent的&lt；替换为&lt;，&gt；替换为&gt;
                            updatedContent = updatedContent.replace(/&lt；/g, '&lt;').replace(/&gt；/g, '&gt;');
                            // 更新块内容
                            if (updatedContent !== blockHTML) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                            }
                        }
                    }

                } catch (e) {
                    console.error('Error converting punctuation:', e);
                }
            }
        });

        // Add new menu item for converting Chinese punctuation to English
        menuItems.push({
            label: this.i18n.blockOperations.convertChineseToEnglish,
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            // 匹配不在HTML标签内的中文符号
                            const regex = /(?<!<[^>]*)(。|，|；|！|？|（|）|：|“|”|‘|’|【|】|｛|｝)(?![^<]*>)/g;

                            // 中文符号到英文符号的映射表
                            const symbolMap = {
                                "。": ".",
                                "，": ",",
                                "；": ";",
                                "！": "!",
                                "？": "?",
                                "（": "(",
                                "）": ")",
                                "：": ":",
                                "‘": "'",
                                "’": "'",
                                "“": '"',
                                "”": '"',
                                "【": "[",
                                "】": "]",
                                "｛": "{",
                                "｝": "}"
                            };

                            let updatedContent = blockHTML.replace(regex, (match) => {
                                return symbolMap[match] || match;
                            });

                            // 更新块内容
                            if (updatedContent !== blockHTML) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Error converting Chinese punctuation to English:', e);
                }
            }
        });

        // Add new menu item for full-width to half-width conversion
        menuItems.push({
            label: this.i18n.blockOperations.fullWidthToHalfWidth,
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            // Convert full-width characters to half-width
                            function toHalfWidth(str: string): string {
                                return str.replace(/[\u2000-\u200b\u202f\u205f\u3000\uff00-\uffef]/g, function (char) {
                                    const code = char.charCodeAt(0);
                                    // Full-width space and other space characters -> half-width space (U+0020)
                                    if (code >= 0x2000 && code <= 0x200B || code === 0x202F || code === 0x205F || code === 0x3000) {
                                        return ' ';
                                    }
                                    // Full-width characters (U+FF01 to U+FF5E) -> half-width (U+0021 to U+007E)
                                    if (code >= 0xFF01 && code <= 0xFF5E) {
                                        return String.fromCharCode(code - 0xFEE0);
                                    }
                                    // Full-width digits (U+FF10 to U+FF19) -> half-width (U+0030 to U+0039)
                                    if (code >= 0xFF10 && code <= 0xFF19) {
                                        return String.fromCharCode(code - 0xFEE0);
                                    }
                                    return char;
                                });
                            }

                            let updatedContent = toHalfWidth(blockHTML);

                            // 更新块内容
                            if (updatedContent !== blockHTML) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Error converting full-width to half-width:', e);
                }
            }
        });
        // 新增：半角转全角（只转换文本节点，保留 HTML 标签）
        menuItems.push({
            label: '半角转全角',
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const blockHTML = block.outerHTML;
                        if (blockHTML) {
                            function toFullWidthChar(ch: string) {
                                if (ch === ' ') return '\u3000';
                                const code = ch.charCodeAt(0);
                                // 跳过英文字母 A-Z 和 a-z
                                if ((code >= 0x41 && code <= 0x5A) || (code >= 0x61 && code <= 0x7A)) {
                                    return ch;
                                }
                                // 跳过数字 0-9
                                if (code >= 0x30 && code <= 0x39) {
                                    return ch;
                                }
                                // 转换其他可映射的 ASCII 可见字符到全角
                                if (code >= 0x21 && code <= 0x7E) {
                                    return String.fromCharCode(code + 0xFEE0);
                                }
                                return ch;
                            }

                            function convertHalfWidthText(text: string): string {
                                let result = '';
                                for (let i = 0; i < text.length; i++) {
                                    const ch = text[i];
                                    // Preserve decimal point between digits, e.g. 7.28
                                    if (ch === '.' && i > 0 && i < text.length - 1 && /\d/.test(text[i - 1]) && /\d/.test(text[i + 1])) {
                                        result += ch;
                                    } else {
                                        result += toFullWidthChar(ch);
                                    }
                                }
                                return result;
                            }

                            function convertTextNodesHtml(html: string): string {
                                const parser = new DOMParser();
                                const doc = parser.parseFromString(html, 'text/html');
                                const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, null, false);
                                const nodes: Node[] = [];
                                while (walker.nextNode()) {
                                    nodes.push(walker.currentNode);
                                }
                                nodes.forEach(node => {
                                    if (node.nodeValue && node.nodeValue.trim() !== '') {
                                        node.nodeValue = convertHalfWidthText(node.nodeValue);
                                    }
                                });
                                return doc.body.innerHTML;
                            }

                            const updatedContent = convertTextNodesHtml(blockHTML);
                            if (updatedContent !== blockHTML) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, blockHTML);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Error converting half-width to full-width:', e);
                }
            }
        });
        // Add new menu item for adjusting image width
        menuItems.push({
            label: this.i18n.blockOperations.adjustImageWidth,
            click: async () => {
                let protyle = detail.protyle;

                // Create dialog
                const dialog = new Dialog({
                    title: this.i18n.blockOperations.imageWidthDialog.title,
                    content: `<div class="b3-dialog__content">
                        <input class="b3-text-field fn__flex-center" type="number" 
                            placeholder="${this.i18n.blockOperations.imageWidthDialog.placeholder}">
                            <span style="margin-left: 1em">px<span>
                    </div>
                    <div class="b3-dialog__action">
                        <button class="b3-button b3-button--cancel">${this.i18n.blockOperations.imageWidthDialog.cancel}</button>
                        <button class="b3-button b3-button--text">${this.i18n.blockOperations.imageWidthDialog.confirm}</button>
                    </div>`,
                    width: "320px",
                });

                const input = dialog.element.querySelector('input') as HTMLInputElement;
                const confirmBtn = dialog.element.querySelector('.b3-button--text');
                const cancelBtn = dialog.element.querySelector('.b3-button--cancel');

                // Focus input when dialog opens
                setTimeout(() => input.focus(), 0);
                // Add enter key handling
                input.addEventListener('keypress', (e) => {
                    if (e.key === 'Enter') {
                        confirmBtn.click();
                    }
                });
                cancelBtn.addEventListener('click', () => {
                    dialog.destroy();
                });

                confirmBtn.addEventListener('click', async () => {
                    const width = parseInt(input.value);
                    if (width > 0) {
                        try {
                            let doOperations: IOperation[] = [];
                            let undoOperations: IOperation[] = [];

                            for (const block of detail.blockElements) {
                                const blockId = block.dataset.nodeId;
                                const oldBlockDom = block.outerHTML;

                                // Find all image spans and update their width
                                let updatedContent = oldBlockDom;
                                const imgHeightSpans = block.querySelectorAll('span[data-type="img"] > span>img');
                                const imgWidthSpans = block.querySelectorAll('span[data-type="img"] > span:nth-child(2)');

                                if (imgHeightSpans.length > 0) {
                                    imgHeightSpans.forEach(styleSpan => {
                                        styleSpan.setAttribute('style', "");
                                    });
                                    imgWidthSpans.forEach(styleSpan => {
                                        styleSpan.setAttribute('style', `width: ${width}px;`);
                                    });


                                    updatedContent = block.outerHTML;
                                    await updateBlock('dom', updatedContent, blockId);

                                    doOperations.push({
                                        action: "update",
                                        id: blockId,
                                        data: updatedContent
                                    });

                                    undoOperations.push({
                                        action: "update",
                                        id: blockId,
                                        data: oldBlockDom
                                    });
                                }
                            }

                            if (doOperations.length > 0) {
                                protyle.getInstance().transaction(doOperations, undoOperations);
                            }
                        } catch (e) {
                            console.error('Error adjusting image width:', e);
                        }
                    }
                    dialog.destroy();
                });
            }
        });

        menuItems.push({
            label: this.i18n.blockOperations.adjustImageHeight,
            click: async () => {
                let protyle = detail.protyle;

                // Create dialog
                const dialog = new Dialog({
                    title: this.i18n.blockOperations.imageHeightDialog.title,
                    content: `<div class="b3-dialog__content">
                        <input class="b3-text-field fn__flex-center" type="number" 
                            placeholder="${this.i18n.blockOperations.imageHeightDialog.placeholder}">
                            <span style="margin-left: 1em">px<span>
                    </div>
                    <div class="b3-dialog__action">
                        <button class="b3-button b3-button--cancel">${this.i18n.blockOperations.imageHeightDialog.cancel}</button>
                        <button class="b3-button b3-button--text">${this.i18n.blockOperations.imageHeightDialog.confirm}</button>
                    </div>`,
                    width: "320px",
                });

                const input = dialog.element.querySelector('input') as HTMLInputElement;
                const confirmBtn = dialog.element.querySelector('.b3-button--text');
                const cancelBtn = dialog.element.querySelector('.b3-button--cancel');

                // Focus input when dialog opens
                setTimeout(() => input.focus(), 0);
                // Add enter key handling
                input.addEventListener('keypress', (e) => {
                    if (e.key === 'Enter') {
                        confirmBtn.click();
                    }
                });
                cancelBtn.addEventListener('click', () => {
                    dialog.destroy();
                });

                confirmBtn.addEventListener('click', async () => {
                    const height = parseInt(input.value);
                    if (height > 0) {
                        try {
                            let doOperations: IOperation[] = [];
                            let undoOperations: IOperation[] = [];

                            for (const block of detail.blockElements) {
                                const blockId = block.dataset.nodeId;
                                const oldBlockDom = block.outerHTML;

                                // Find all image spans and update their height
                                let updatedContent = oldBlockDom;
                                const imgHeightSpans = block.querySelectorAll('span[data-type="img"] > span>img');
                                const imgWidthSpans = block.querySelectorAll('span[data-type="img"] > span:nth-child(2)');

                                if (imgHeightSpans.length > 0) {
                                    imgHeightSpans.forEach(styleSpan => {
                                        styleSpan.setAttribute('style', `height: ${height}px;`);
                                    });
                                    // imgWidthSpan的style设置为空
                                    imgWidthSpans.forEach(styleSpan => {
                                        styleSpan.setAttribute('style', '');
                                    });


                                    updatedContent = block.outerHTML;
                                    await updateBlock('dom', updatedContent, blockId);

                                    doOperations.push({
                                        action: "update",
                                        id: blockId,
                                        data: updatedContent
                                    });

                                    undoOperations.push({
                                        action: "update",
                                        id: blockId,
                                        data: oldBlockDom
                                    });
                                }
                            }

                            if (doOperations.length > 0) {
                                protyle.getInstance().transaction(doOperations, undoOperations);
                            }
                        } catch (e) {
                            console.error('Error adjusting image height:', e);
                        }
                    }
                    dialog.destroy();
                });
            }
        });
        // Add new menu item for setting code block language
        menuItems.push({
            label: this.i18n.blockOperations.setCodeLanguage,
            click: async () => {
                let protyle = detail.protyle;

                // Create dialog
                const dialog = new Dialog({
                    title: this.i18n.blockOperations.codeLanguageDialog.title,
                    content: `<div class="b3-dialog__content">
                        <input class="b3-text-field fn__flex-center" type="text"  style="width: 90%"
                            placeholder="${this.i18n.blockOperations.codeLanguageDialog.placeholder}">
                    </div>
                    <div class="b3-dialog__action">
                        <button class="b3-button b3-button--cancel">${this.i18n.blockOperations.codeLanguageDialog.cancel}</button>
                        <button class="b3-button b3-button--text">${this.i18n.blockOperations.codeLanguageDialog.confirm}</button>
                    </div>`,
                    width: "250px",
                });
                const input = dialog.element.querySelector('input') as HTMLInputElement;
                const confirmBtn = dialog.element.querySelector('.b3-button--text');
                const cancelBtn = dialog.element.querySelector('.b3-button--cancel');

                // Focus input when dialog opens
                setTimeout(() => input.focus(), 0);

                // Add enter key handling
                input.addEventListener('keypress', (e) => {
                    if (e.key === 'Enter') {
                        confirmBtn.click();
                    }
                });

                cancelBtn.addEventListener('click', () => {
                    dialog.destroy();
                });

                confirmBtn.addEventListener('click', async () => {
                    const language = input.value.trim();
                    try {
                        let doOperations: IOperation[] = [];
                        let undoOperations: IOperation[] = [];

                        for (const block of detail.blockElements) {
                            const blockId = block.dataset.nodeId;
                            if (block.dataset.type === "NodeCodeBlock") {
                                const content = (await getBlockKramdown(blockId)).kramdown;
                                const oldBlockDom = block.outerHTML;

                                // Extract the code content between ``` marks
                                const codeMatch = content.match(/```[^\n]*\n([\s\S]*?)```/);
                                if (codeMatch) {
                                    const codeContent = codeMatch[1];
                                    // Create new markdown with the specified language
                                    const newContent = '```' + language + '\n' + codeContent + '```';

                                    // Update block content
                                    await updateBlock('markdown', newContent, blockId);

                                    // Create new DOM for the updated content
                                    let lute = window.Lute.New();
                                    let newBlockDom = lute.Md2BlockDOM(newContent);
                                    newBlockDom = newBlockDom.replace(/data-node-id="[^"]*"/, `data-node-id="${blockId}"`);

                                    // Add to operations arrays
                                    doOperations.push({
                                        action: "update",
                                        id: blockId,
                                        data: newBlockDom
                                    });
                                    undoOperations.push({
                                        action: "update",
                                        id: blockId,
                                        data: oldBlockDom
                                    });
                                }
                            }
                        }

                        // Execute transaction if there are operations
                        if (doOperations.length > 0) {
                            protyle.getInstance().transaction(doOperations, undoOperations);
                        }
                    } catch (e) {
                        console.error('Error setting code language:', e);
                    }
                    dialog.destroy();
                });
            }
        });


        menuItems.push({
            label: this.i18n.blockOperations.convertReference,
            click: async () => {
                let protyle = detail.protyle;
                try {
                    for (const block of detail.blockElements) {
                        const blockId = block.dataset.nodeId;
                        const oldBlockDom = block.outerHTML;

                        // Find all block reference spans
                        const refSpans = block.querySelectorAll('span[data-type="block-ref"]');

                        if (refSpans.length > 0) {
                            let updatedContent = oldBlockDom;

                            for (const refSpan of refSpans) {
                                const refId = refSpan.getAttribute('data-id');
                                const refText = refSpan.textContent;

                                // Create new link element
                                const linkHTML = `<span data-type="a" data-href="siyuan://blocks/${refId}">${refText}</span>`;

                                // Replace ref span with link span in HTML
                                updatedContent = updatedContent.replace(refSpan.outerHTML, linkHTML);
                            }

                            // Update block with new content
                            if (updatedContent !== oldBlockDom) {
                                await updateBlock('dom', updatedContent, blockId);
                                protyle.getInstance().updateTransaction(blockId, updatedContent, oldBlockDom);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Error converting references to links:', e);
                }
            }
        });

        menuItems.push({
            label: "复制为富文本",
            click: async () => {
                try {
                    let combinedHTML = '';
                    for (const block of detail.blockElements) {
                        // Export only the selected block and explicitly omit the document title.
                        const blockId = block.dataset.nodeId;
                        try {
                            const res = await exportMdContent(blockId, { yfm: false, addTitle: false });
                            const markdown = res?.content || '';
                            let html = markdown ? window.Lute.New().MarkdownStr('', markdown) : '';
                            if (!html) continue;

                            // Parse the HTML and convert <span data-type="strong" ...> to <strong ...>
                            const parser = new DOMParser();
                            const doc = parser.parseFromString(html, 'text/html');

                            // 转换常见 span[data-type] 为语义标签（保留下划线、斜体、删除线、上下标）
                            const mapping: { [key: string]: string } = {
                                'strong': 'strong',
                                'em': 'em',
                                'italic': 'em',
                                'u': 'u',
                                'del': 's',
                                's': 's',
                                'strike': 's',
                                'sup': 'sup',
                                'sub': 'sub'
                            };

                            Object.keys(mapping).forEach(key => {
                                const tag = mapping[key];
                                const spans = doc.querySelectorAll(`span[data-type*="${key}"]`);
                                spans.forEach(span => {
                                    const el = doc.createElement(tag);
                                    for (let i = 0; i < span.attributes.length; i++) {
                                        const attr = span.attributes[i];
                                        if (attr.name === 'data-type') continue;
                                        el.setAttribute(attr.name, attr.value);
                                    }
                                    if (tag === 'sup') {
                                        el.setAttribute('style', (el.getAttribute('style') || '') + 'vertical-align: super; font-size: smaller;');
                                    } else if (tag === 'sub') {
                                        el.setAttribute('style', (el.getAttribute('style') || '') + 'vertical-align: sub; font-size: smaller;');
                                    }
                                    el.innerHTML = span.innerHTML;
                                    span.parentNode?.replaceChild(el, span);
                                });
                            });

                            // 移除颜色相关样式，保留其他文本样式
                            function filterStyle(styleStr: string): string {
                                if (!styleStr) return '';
                                return styleStr
                                    .split(';')
                                    .map(s => s.trim())
                                    .filter(s => s)
                                    .filter(decl => {
                                        const prop = decl.split(':')[0].trim().toLowerCase();
                                        if (prop.includes('color') || prop.includes('background') || prop === 'fill' || prop === 'stroke') return false;
                                        if (decl.includes('var(--b3-')) return false;
                                        return true;
                                    })
                                    .join('; ');
                            }

                            const styledEls = doc.querySelectorAll('[style]');
                            styledEls.forEach(el => {
                                const s = el.getAttribute('style') || '';
                                const filtered = filterStyle(s);
                                if (filtered !== s) {
                                    if (filtered) el.setAttribute('style', filtered);
                                    else el.removeAttribute('style');
                                }
                            });

                            // Append processed HTML
                            combinedHTML += doc.body.innerHTML + '\n';
                        } catch (err) {
                            console.error('Error exporting rich text for block', block.dataset.nodeId, err);
                        }
                    }

                    // Copy combined HTML to clipboard as rich text
                    if (combinedHTML.trim()) {
                        await navigator.clipboard.write([
                            new ClipboardItem({
                                'text/html': new Blob([combinedHTML.trim()], { type: 'text/html' }),
                            })
                        ]);
                        showMessage("已复制为富文本");
                    } else {
                        showMessage("没有可复制的富文本内容");
                    }
                } catch (e) {
                    console.error('Error copying as rich text:', e);
                    showMessage("复制为富文本失败");
                }
            }
        });

        const groupMenuItems = (labels: string[], groupLabel: string) => {
            const indexes = labels
                .map(label => menuItems.findIndex(item => item.label === label))
                .filter(index => index >= 0);
            if (indexes.length === 0) return;

            const insertionIndex = Math.min(...indexes);
            const groupedItems = labels
                .map(label => menuItems.find(item => item.label === label))
                .filter(Boolean);
            indexes.sort((a, b) => b - a).forEach(index => menuItems.splice(index, 1));
            menuItems.splice(insertionIndex, 0, {
                label: groupLabel,
                submenu: groupedItems
            });
        };

        const moveMenuItemAfter = (label: string, targetLabel: string) => {
            const itemIndex = menuItems.findIndex(item => item.label === label);
            if (itemIndex < 0) return;
            const [item] = menuItems.splice(itemIndex, 1);
            const targetIndex = menuItems.findIndex(menuItem => menuItem.label === targetLabel);
            menuItems.splice(targetIndex >= 0 ? targetIndex + 1 : menuItems.length, 0, item);
        };

        groupMenuItems([
            '英文符号转中文符号',
            this.i18n.blockOperations.convertChineseToEnglish,
            this.i18n.blockOperations.fullWidthToHalfWidth,
            '半角转全角'
        ], this.i18n.blockOperations.punctuationProcessing);
        groupMenuItems([
            this.i18n.blockOperations.adjustImageWidth,
            this.i18n.blockOperations.adjustImageHeight
        ], this.i18n.blockOperations.imageProcessing);
        moveMenuItemAfter(
            this.i18n.blockOperations.convertReference,
            this.i18n.blockOperations.removeLinks
        );
        moveMenuItemAfter('复制为富文本', this.i18n.blockOperations.copyMultiLevel);

        // Add new menu item for multi-level list copying
        menu.addItem({
            icon: "iconPaste",
            label: "文本处理",
            submenu: menuItems
        });
    }
}
