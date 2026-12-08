// Traducción de las pantallas (RF-56) a partir de un diccionario español → inglés / creole.
//
// Las pantallas están escritas en español. Cuando el idioma elegido es otro, este traductor
// mira el texto que aparece en pantalla (y los atributos como placeholder o aria-label) y lo
// cambia por su traducción si está en el diccionario. Así se traducen también los avisos y
// errores que se arman en el código. Lo que no está en el diccionario (por ejemplo, el título
// de un reporte que escribió una persona) se deja tal cual.
//
// Para que un bloque no se traduzca nunca, se marca con translate="no" o la clase "notranslate".

export type Phrase = readonly [es: string, en: string, ht: string];

/** Atributos con texto visible o leído por lectores de pantalla. */
export const TRANSLATED_ATTRIBUTES = ['placeholder', 'aria-label', 'title', 'alt', 'label', 'helper-text', 'error-text', 'cancel-text', 'ok-text', 'data-tooltip'];
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'NOSCRIPT', 'svg', 'SVG']);
const PLACEHOLDER = /\{(\d+)\}/g;

const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim();
const escapeRegex = (text: string): string => text.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');

interface Pattern {
  regex: RegExp;
  output: string;
}

/** Diccionario listo para un idioma: frases exactas y frases con partes variables ({0}, {1}…). */
export class PhraseBook {
  private readonly exact = new Map<string, string>();
  private readonly patterns: Pattern[] = [];
  private readonly cache = new Map<string, string | null>();

  constructor(phrases: readonly Phrase[], index: 1 | 2) {
    for (const phrase of phrases) {
      const source = normalize(phrase[0]);
      const target = phrase[index] || phrase[1];
      if (!source || !target) continue;
      if (/\{\d+\}/.test(source)) {
        // Solo patrones con texto fijo suficiente (evita que "{0} · {1}" cambie cualquier cosa).
        if (source.replace(PLACEHOLDER, '').replace(/[^\p{L}]/gu, '').length < 3) continue;
        const parts = source.split(PLACEHOLDER);
        let regex = '^';
        const order: number[] = [];
        parts.forEach((part, i) => {
          if (i % 2 === 0) regex += escapeRegex(part);
          else {
            order.push(Number(part));
            regex += '(.+?)';
          }
        });
        // Reordena {n} de la traducción según el orden en que aparecen en el español.
        const output = target.replace(PLACEHOLDER, (_m, n: string) => `{${order.indexOf(Number(n))}}`);
        this.patterns.push({ regex: new RegExp(regex + '$', 's'), output });
      } else {
        this.exact.set(source, target);
      }
    }
    // Los patrones con más texto fijo primero (más específicos).
    this.patterns.sort((a, b) => b.regex.source.length - a.regex.source.length);
  }

  /** Traducción de un texto completo; null si no está en el diccionario. */
  translate(text: string): string | null {
    const source = normalize(text);
    if (!source) return null;
    if (this.cache.has(source)) return this.cache.get(source) ?? null;
    let result: string | null = this.exact.get(source) ?? null;
    if (result === null) {
      for (const pattern of this.patterns) {
        const match = pattern.regex.exec(source);
        if (!match) continue;
        const values = match.slice(1);
        // Las partes variables también se traducen si son frases conocidas (ej. un estado).
        result = pattern.output.replace(PLACEHOLDER, (_m, n: string) => {
          const value = values[Number(n)] ?? '';
          return this.exact.get(normalize(value)) ?? value;
        });
        break;
      }
    }
    if (this.cache.size > 5000) this.cache.clear();
    this.cache.set(source, result);
    return result;
  }

  /** Igual que translate, pero conserva los espacios de los bordes y devuelve el original si no hay traducción. */
  translateKeepingSpaces(text: string): string {
    const translated = this.translate(text);
    if (translated === null) return text;
    const leading = /^\s*/.exec(text)?.[0] ?? '';
    const trailing = /\s*$/.exec(text)?.[0] ?? '';
    return leading + translated + trailing;
  }
}

/** Traduce y vigila un árbol del documento. Devuelve una función para dejar de vigilar. */
export function startDomTranslation(book: PhraseBook, root: Node = document.body): () => void {
  // Último valor que escribió el traductor en cada nodo, para no traducir dos veces.
  const written = new WeakMap<Node, string>();
  const writtenAttributes = new WeakMap<Element, Map<string, string>>();

  const skipped = (element: Element | null): boolean => {
    for (let current = element; current; current = current.parentElement) {
      if (SKIP_TAGS.has(current.tagName)) return true;
      if (current.getAttribute('translate') === 'no' || current.classList.contains('notranslate')) return true;
      if ((current as HTMLElement).isContentEditable) return true;
    }
    return false;
  };

  const translateText = (node: Text): void => {
    const value = node.data;
    if (written.get(node) === value || !/\p{L}/u.test(value)) return;
    if (skipped(node.parentElement)) return;
    const next = book.translateKeepingSpaces(value);
    if (next !== value) node.data = next;
    written.set(node, next);
  };

  const translateAttributes = (element: Element): void => {
    for (const name of TRANSLATED_ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (!value || !/\p{L}/u.test(value)) continue;
      let done = writtenAttributes.get(element);
      if (done?.get(name) === value) continue;
      const translated = book.translate(value);
      if (translated !== null && translated !== value) element.setAttribute(name, translated);
      if (!done) writtenAttributes.set(element, (done = new Map()));
      done.set(name, translated ?? value);
    }
  };

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      translateText(node as Text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      // En un cuadro de texto no se toca lo que escribe la persona, pero sí su texto de ayuda (placeholder).
      if (element.tagName === 'TEXTAREA') {
        if (!skipped(element.parentElement)) translateAttributes(element);
        return;
      }
      if (skipped(element)) return;
      translateAttributes(element);
    }
    for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
  };

  walk(root);
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'characterData') translateText(mutation.target as Text);
      else if (mutation.type === 'attributes') {
        const element = mutation.target as Element;
        if (!skipped(element.tagName === 'TEXTAREA' ? element.parentElement : element)) translateAttributes(element);
      } else mutation.addedNodes.forEach(walk);
    }
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: TRANSLATED_ATTRIBUTES });

  // Preguntas del navegador (confirmar, avisos) que se arman en el código.
  const originalConfirm = window.confirm.bind(window);
  const originalAlert = window.alert.bind(window);
  window.confirm = (message?: string) => originalConfirm(message ? book.translateKeepingSpaces(String(message)) : message);
  window.alert = (message?: unknown) => originalAlert(message ? book.translateKeepingSpaces(String(message)) : message);

  // Título de la pestaña.
  const titleBefore = document.title;
  const translatedTitle = book.translate(titleBefore);
  if (translatedTitle) document.title = translatedTitle;

  return () => {
    observer.disconnect();
    window.confirm = originalConfirm;
    window.alert = originalAlert;
  };
}
