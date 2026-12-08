import { PhraseBook, startDomTranslation, type Phrase } from './dom-translator';
import { PHRASES } from './phrases';

const sample: Phrase[] = [
  ['Mis reportes', 'My reports', 'Rapò mwen yo'],
  ['Reportado', 'Reported', 'Rapòte'],
  ['“{0}” pasó a {1}.', '“{0}” moved to {1}.', '“{0}” pase nan {1}.'],
  ['Página {0} de {1}', 'Page {0} of {1}', 'Paj {0} sou {1}'],
  ['{0} de {1}', 'not allowed', 'not allowed'],
  ['Buscar reportes', 'Search reports', 'Chèche rapò'],
  ['Solo en inglés', 'English only', ''],
];

const flush = () => new Promise((resolve) => setTimeout(resolve));

describe('Traducción de pantallas (RF-56): diccionario', () => {
  const en = new PhraseBook(sample, 1);
  const ht = new PhraseBook(sample, 2);

  it('traduce frases exactas sin importar espacios', () => {
    expect(en.translate('Mis reportes')).toBe('My reports');
    expect(en.translate('  Mis\n   reportes ')).toBe('My reports');
    expect(ht.translate('Mis reportes')).toBe('Rapò mwen yo');
  });

  it('traduce frases con partes variables y también traduce esas partes si son conocidas', () => {
    expect(en.translate('Página 2 de 9')).toBe('Page 2 of 9');
    expect(en.translate('“Hoyo en la calle” pasó a Reportado.')).toBe('“Hoyo en la calle” moved to Reported.');
  });

  it('no usa patrones casi sin texto fijo (no cambian cualquier cosa)', () => {
    expect(en.translate('3 de 5')).toBeNull();
  });

  it('deja tal cual lo que no conoce (por ejemplo, lo que escriben las personas)', () => {
    expect(en.translate('Hay un hoyo frente a mi casa')).toBeNull();
    expect(en.translateKeepingSpaces('  Texto libre ')).toBe('  Texto libre ');
  });

  it('conserva los espacios de los bordes', () => {
    expect(en.translateKeepingSpaces(' Mis reportes ')).toBe(' My reports ');
  });

  it('si falta el creole usa el inglés', () => {
    expect(ht.translate('Solo en inglés')).toBe('English only');
  });
});

describe('Traducción de pantallas (RF-56): en el documento', () => {
  let stop: () => void;
  afterEach(() => {
    stop?.();
    document.body.innerHTML = '';
  });

  it('traduce el texto y los atributos que ya están y los que aparecen después', async () => {
    document.body.innerHTML = '<main><h1>Mis reportes</h1><input placeholder="Buscar reportes" aria-label="Buscar reportes"></main>';
    stop = startDomTranslation(new PhraseBook(sample, 1), document.body);
    expect(document.querySelector('h1')?.textContent).toBe('My reports');
    expect(document.querySelector('input')?.getAttribute('placeholder')).toBe('Search reports');
    expect(document.querySelector('input')?.getAttribute('aria-label')).toBe('Search reports');

    const later = document.createElement('p');
    later.textContent = 'Página 1 de 3';
    document.body.appendChild(later);
    await flush();
    expect(later.textContent).toBe('Page 1 of 3');

    // Angular cambia el texto de un nodo existente.
    later.firstChild!.textContent = 'Página 2 de 3';
    await flush();
    expect(later.textContent).toBe('Page 2 of 3');
  });

  it('no toca lo marcado con translate="no", los campos de texto ni el código', async () => {
    document.body.innerHTML = '<p translate="no">Mis reportes</p><textarea>Mis reportes</textarea><code>Mis reportes</code><p class="notranslate"><b>Reportado</b></p>';
    stop = startDomTranslation(new PhraseBook(sample, 1), document.body);
    expect(document.querySelector('p')?.textContent).toBe('Mis reportes');
    expect(document.querySelector('textarea')?.value).toBe('Mis reportes');
    expect(document.querySelector('code')?.textContent).toBe('Mis reportes');
    expect(document.querySelector('b')?.textContent).toBe('Reportado');
  });

  it('traduce el texto de ayuda de un cuadro de texto sin tocar lo escrito', () => {
    document.body.innerHTML = '<textarea placeholder="Mis reportes">Mis reportes</textarea>';
    stop = startDomTranslation(new PhraseBook(sample, 1), document.body);
    expect(document.querySelector('textarea')?.getAttribute('placeholder')).toBe('My reports');
    expect(document.querySelector('textarea')?.value).toBe('Mis reportes');
  });

  it('traduce las preguntas de confirmación del navegador', () => {
    const asked: string[] = [];
    const original = window.confirm;
    window.confirm = (message?: string) => {
      asked.push(String(message));
      return true;
    };
    try {
      stop = startDomTranslation(new PhraseBook(sample, 1), document.body);
      window.confirm('Mis reportes');
      expect(asked).toEqual(['My reports']);
    } finally {
      stop();
      window.confirm = original;
    }
  });
});

describe('Diccionario de la app', () => {
  it('cada frase tiene inglés y creole con las mismas partes variables', () => {
    const marks = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort().join();
    const bad = PHRASES.filter(([es, en, ht]) => !en || !ht || marks(es) !== marks(en) || marks(es) !== marks(ht));
    expect(bad).toEqual([]);
    expect(PHRASES.length).toBeGreaterThan(1000);
  });

  it('traduce textos reales de varias pantallas', () => {
    const en = new PhraseBook(PHRASES, 1);
    const ht = new PhraseBook(PHRASES, 2);
    expect(en.translate('Lo que pasa a tu alrededor')).toBe('What is happening around you');
    expect(en.translate('Jornadas comunitarias')).toBe('Community days');
    expect(en.translate('Tus reportes · 3 abiertos, 2 resueltos')).toBe('Your reports · 3 open, 2 solved');
    expect(en.translate('Selecciona el lugar en el mapa')).toBe('Select the location on the map');
    expect(en.translate('Ubicación seleccionada: La Vega, La Vega')).toBe('Location selected: La Vega, La Vega');
    expect(ht.translate('Toca el mapa o arrastra el marcador. La provincia, el municipio y el punto de encuentro se completan automáticamente.'))
      .toBe('Tape kat la oswa trennen makè a. Pwovens lan, minisipalite a ak pwen rankont lan ap ranpli otomatikman.');
    expect(ht.translate('Política de privacidad')).toBe('Règ konfidansyalite');
  });
});
