/** Browser-local course document extraction. No documents leave this device. */

const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_PDF_PAGES = 60;
const MAX_TEXT_CHARS = 2_000_000;
const MAX_DOCX_XML_CHARS = 12_000_000;

class CourseFileError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CourseFileError';
  }
}

function cleanText(text) {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00A0/g, ' ')
    .replace(/\f/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

function checkTextLength(text) {
  if (text.length > MAX_TEXT_CHARS) {
    throw new CourseFileError('This document contains too much text to review at once. Split it into smaller files or paste the assignment and module sections you need.');
  }
  return text;
}

function readableLength(text) {
  return text.replace(/\s/g, '').length;
}

function formatPageNumbers(numbers) {
  const visible = numbers.slice(0, 8).join(', ');
  return numbers.length > 8 ? `${visible}, and ${numbers.length - 8} more` : visible;
}

/**
 * Preserve PDF logical line endings and useful table-column spacing. Geometry
 * is only a fallback when the PDF's text items do not carry hasEOL markers.
 */
function pdfPageText(items) {
  const lines = [];
  let line = '';
  let previous = null;
  let ambiguousLayout = false;

  const flush = (paragraph = false) => {
    if (line.trim()) lines.push(line.trimEnd());
    if (paragraph && lines.length && lines.at(-1) !== '') lines.push('');
    line = '';
    previous = null;
  };

  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const value = item.str.replace(/\u0000/g, '');
    const matrix = Array.isArray(item.transform) ? item.transform : [];
    const x = Number(matrix[4]);
    const y = Number(matrix[5]);
    const height = Math.max(1, Number(item.height) || Math.hypot(Number(matrix[2]) || 0, Number(matrix[3]) || 0) || 10);
    const width = Math.max(0, Number(item.width) || 0);

    if (matrix.length && (Math.abs(Number(matrix[1]) || 0) > 0.5 || Math.abs(Number(matrix[2]) || 0) > 0.5)) {
      ambiguousLayout = true;
    }

    if (previous && Number.isFinite(y) && Number.isFinite(previous.y)) {
      const deltaY = Math.abs(y - previous.y);
      const lineHeight = Math.max(1, Math.min(height, previous.height));
      if (deltaY > Math.max(3, lineHeight * 0.65)) {
        flush(deltaY > Math.max(height, previous.height) * 1.8);
      } else if (Number.isFinite(x) && Number.isFinite(previous.x)) {
        const gap = x - previous.x - previous.width;
        if (gap < -lineHeight * 2) {
          // A backwards jump can be a new column, overprinted text, or an RTL
          // run. Keep the text separate and ask the user to review its order.
          ambiguousLayout = true;
          flush();
        } else if (line && value && !/\s$/.test(line) && !/^\s/.test(value)) {
          if (gap > lineHeight * 1.8) line += '\t';
          else if (gap > lineHeight * 0.12) line += ' ';
        }
      }
    }

    line += value;
    previous = { x, y, width, height };
    if (item.hasEOL) flush();
  }
  flush();
  return { text: cleanText(lines.join('\n')), ambiguousLayout };
}

async function readPDF(file) {
  if (typeof Promise.withResolvers !== 'function' || typeof URL.parse !== 'function' || typeof DOMMatrix === 'undefined') {
    throw new CourseFileError('This browser does not support the PDF reader. Try a current browser version, upload a TXT or DOCX copy, or paste the coursework text.');
  }

  let pdfjs;
  try {
    pdfjs = await import('../vendor/pdf.mjs');
  } catch {
    throw new CourseFileError('The PDF reader could not load. Refresh the page and try again, or paste the coursework text instead.');
  }
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.mjs', import.meta.url).href;

  let loadingTask;
  let pdf;
  try {
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      isEvalSupported: false,
      useWorkerFetch: false,
      disableFontFace: true,
      disableAutoFetch: true,
    });
    pdf = await loadingTask.promise;
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new CourseFileError(`This PDF has ${pdf.numPages} pages. The limit is ${MAX_PDF_PAGES} pages per file. Split it into smaller files or paste the relevant assignment sections; no pages have been imported.`);
    }

    const pages = [];
    const lowTextPages = [];
    const failedPages = [];
    let ambiguousLayout = false;
    let totalChars = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      let page;
      try {
        page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        const result = pdfPageText(content.items);
        totalChars += result.text.length;
        if (totalChars > MAX_TEXT_CHARS) {
          throw new CourseFileError('This PDF contains too much text to review at once. Split it into smaller files or paste the assignment and module sections you need.');
        }
        pages.push(result.text);
        if (readableLength(result.text) < 10) lowTextPages.push(pageNumber);
        ambiguousLayout ||= result.ambiguousLayout;
      } catch (error) {
        if (error instanceof CourseFileError) throw error;
        failedPages.push(pageNumber);
        pages.push('');
      } finally {
        page?.cleanup();
      }
    }

    const text = cleanText(pages.join('\n\n'));
    if (readableLength(text) < 20) {
      throw new CourseFileError('No usable selectable text was found in this PDF. It may be scanned or image-based. Run OCR in your document app and upload the searchable copy, or paste the module and assignment text here.');
    }

    const warnings = ['PDF text order can differ from the page layout. Review the extracted tasks, deadlines, and time estimates before adding them.'];
    if (failedPages.length) {
      warnings.push(`Text could not be read from page(s) ${formatPageNumbers(failedPages)}. This is a partial extraction. Add missing coursework from those pages manually or paste it.`);
    }
    if (lowTextPages.length) {
      warnings.push(`Page(s) ${formatPageNumbers(lowTextPages)} had little or no selectable text. Check for scanned content, images, or blank pages; image text was not read.`);
    }
    if (ambiguousLayout) {
      warnings.push('Some text uses columns, overlapping positions, or rotation. Check that each duration and deadline is matched to the right task.');
    }
    return { text, warnings };
  } catch (error) {
    if (error instanceof CourseFileError) throw error;
    if (error?.name === 'PasswordException') {
      throw new CourseFileError('This PDF is password-protected. Upload an unlocked copy that you can access, or paste the coursework text.');
    }
    if (error?.name === 'InvalidPDFException') {
      throw new CourseFileError('This file could not be read as a PDF. Open and export it again, or upload a TXT or DOCX copy.');
    }
    throw new CourseFileError('The PDF text could not be extracted in this browser. Try a current browser version, upload a TXT or DOCX copy, or paste the coursework text.');
  } finally {
    try {
      if (pdf) await pdf.destroy();
      else if (loadingTask) await loadingTask.destroy();
    } catch {
      // Cleanup failure must not replace the actionable extraction result.
    }
  }
}

function readZipEntryText(entry) {
  return new Promise((resolve, reject) => {
    let length = 0;
    let finished = false;
    const parts = [];
    const stream = entry.internalStream('string');
    stream.on('data', chunk => {
      if (finished) return;
      length += chunk.length;
      if (length > MAX_DOCX_XML_CHARS) {
        finished = true;
        stream.pause();
        reject(new CourseFileError('The text inside this DOCX is too large to read at once. Save a smaller document with the coursework sections you need, or paste those sections.'));
        return;
      }
      parts.push(chunk);
    });
    stream.on('error', error => {
      if (!finished) {
        finished = true;
        reject(error);
      }
    });
    stream.on('end', () => {
      if (!finished) {
        finished = true;
        resolve(parts.join(''));
      }
    });
    stream.resume();
  });
}

function paragraphText(element) {
  if (element.nodeType !== 1) return '';
  const name = element.localName;
  if (name === 't') return element.textContent || '';
  if (name === 'tab') return '\t';
  if (name === 'br' || name === 'cr') return '\n';
  if (['del', 'delText', 'instrText', 'drawing', 'pict', 'object'].includes(name)) return '';
  return Array.from(element.children).map(paragraphText).join('');
}

function directChildren(element, name) {
  return Array.from(element.children).filter(child => child.localName === name);
}

function wordBlocks(element) {
  if (element.nodeType !== 1) return [];
  if (element.localName === 'p') return [paragraphText(element)];
  if (element.localName === 'tbl') {
    return directChildren(element, 'tr').map(row => directChildren(row, 'tc')
      .map(cell => Array.from(cell.children).flatMap(wordBlocks).map(cleanText).filter(Boolean).join('\n'))
      .join('\t'));
  }
  if (['del', 'drawing', 'pict', 'object'].includes(element.localName)) return [];
  return Array.from(element.children).flatMap(wordBlocks);
}

async function readDOCX(file) {
  if (!globalThis.JSZip?.loadAsync || typeof DOMParser === 'undefined') {
    throw new CourseFileError('The Word document reader could not load. Refresh the page and try again, or paste the coursework text.');
  }
  try {
    const zip = await globalThis.JSZip.loadAsync(await file.arrayBuffer());
    const entry = zip.file('word/document.xml');
    if (!entry) throw new CourseFileError('This file does not contain a readable Word document. Save it as DOCX or TXT and try again.');
    const xml = await readZipEntryText(entry);
    if (/<!DOCTYPE/i.test(xml)) {
      throw new CourseFileError('This Word file uses an unsupported document structure. Save a fresh DOCX or TXT copy, or paste the coursework text.');
    }
    const parsed = new DOMParser().parseFromString(xml, 'application/xml');
    if (parsed.getElementsByTagNameNS('*', 'parsererror').length) {
      throw new CourseFileError('The Word document text is damaged or could not be read. Save a fresh DOCX or TXT copy, or paste the coursework text.');
    }
    const body = parsed.getElementsByTagNameNS('*', 'body')[0];
    if (!body) throw new CourseFileError('No document body was found in this Word file. Save a fresh DOCX or paste the coursework text.');
    const text = checkTextLength(cleanText(wordBlocks(body).join('\n')));
    if (!readableLength(text)) {
      throw new CourseFileError('No readable text was found in this Word file. If it contains scanned pages or screenshots, run OCR or paste the module and assignment text.');
    }
    const warnings = [];
    if (body.getElementsByTagNameNS('*', 'tbl').length) {
      warnings.push('Tables were extracted as text rows and columns. Check that each deadline and duration is matched to the right assignment.');
    }
    if (['drawing', 'pict', 'object', 'txbxContent'].some(name => body.getElementsByTagNameNS('*', name).length)) {
      warnings.push('Text in images, embedded objects, and text boxes was not read. Add any coursework shown only in those elements manually.');
    }
    if (zip.file(/^word\/(?:header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/).length) {
      warnings.push('Headers, footers, notes, and comments were not included. Check them for any additional course information.');
    }
    return { text, warnings };
  } catch (error) {
    if (error instanceof CourseFileError) throw error;
    throw new CourseFileError('This DOCX could not be opened. It may be damaged, encrypted, or in an older Word format. Save a fresh DOCX or TXT copy, or paste the coursework text.');
  }
}

/**
 * Read a student-selected file into reviewable text. Returns extraction warnings
 * rather than treating partial or uncertain text as a complete course import.
 */
export async function readCourseFile(file) {
  if (!file || typeof file.arrayBuffer !== 'function' || typeof file.text !== 'function') {
    throw new CourseFileError('Choose a PDF, DOCX, TXT, CSV, or Markdown file to import.');
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    throw new CourseFileError('This file is empty or unreadable. Choose a file with coursework text, or paste the text here.');
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new CourseFileError('The file limit is 12 MB. Split this file into smaller parts or paste the module and assignment sections you need.');
  }

  const extension = String(file.name || '').split('.').pop().toLowerCase();
  if (extension === 'pdf') return readPDF(file);
  if (extension === 'docx') return readDOCX(file);
  if (!['txt', 'csv', 'md', 'markdown'].includes(extension)) {
    throw new CourseFileError('Choose a PDF, DOCX, TXT, CSV, or Markdown file. For older Word files, save a DOCX copy or paste the coursework text.');
  }

  let raw;
  try {
    raw = await file.text();
  } catch {
    throw new CourseFileError('This text file could not be read. Save a UTF-8 copy and try again, or paste its contents.');
  }
  if (raw.includes('\u0000')) {
    throw new CourseFileError('This file does not look like readable UTF-8 text. Save it as UTF-8 TXT or CSV, or paste its contents.');
  }
  const text = checkTextLength(cleanText(raw));
  if (!readableLength(text)) {
    throw new CourseFileError('This file has no coursework text. Choose another file or paste the assignment details.');
  }
  const warnings = raw.includes('\uFFFD')
    ? ['Some characters could not be decoded. Check the text, or save the original file as UTF-8 and import it again.']
    : [];
  return { text, warnings };
}
