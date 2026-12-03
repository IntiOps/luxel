// `luxel test` (Sprint 12.3, ADR-061 §5): the served page, read as a browser reads it. The HTML is
// parsed with the conformant HTML5 parser the host itself uses (@luxel-framework/check/markup, parse5); what
// the harness knows of a page comes from this tree, never from patterns in the text.
import { type MarkupDocument, type MarkupElement, type MarkupNode, parseDocument } from '@luxel-framework/check/markup';

export type PageElement = MarkupElement;

const isElement = (node: MarkupNode): node is MarkupElement => 'tagName' in node;

/** The value of an attribute, or undefined when the element does not have it. */
export const attribute = (element: PageElement, name: string): string | undefined => element.attrs.find((a) => a.name === name)?.value;

/** The element's child elements. */
export const children = (element: PageElement): PageElement[] => element.childNodes.filter(isElement);

/**
 * The element's descendants, in document order. As in a browser, the content of a `<template>` is
 * not part of the document (parse5 keeps it apart), so it is not walked.
 */
export function descendants(root: PageElement | MarkupDocument): PageElement[] {
  const found: PageElement[] = [];
  const walk = (parent: { childNodes: MarkupNode[] }): void => {
    for (const node of parent.childNodes) {
      if (!isElement(node)) continue;
      found.push(node);
      walk(node);
    }
  };
  walk(root);
  return found;
}

/** The text of an element and its descendants (the DOM's textContent). */
export function textOf(element: PageElement): string {
  let text = '';
  for (const node of element.childNodes) {
    if (isElement(node)) text += textOf(node);
    else if (node.nodeName === '#text') text += (node as { value: string }).value;
  }
  return text;
}

/** The elements inside a `<template>` (its inert content), or none when the element is not a template. */
export function templateContent(element: PageElement): PageElement[] {
  const content = (element as { content?: { childNodes: MarkupNode[] } }).content;
  return element.tagName === 'template' && content ? content.childNodes.filter(isElement) : [];
}

export interface ServedPage {
  /** The document's `<title>`. */
  title: string;
  /** The context elements of the page (`data-luxel-context`), in document order. */
  contexts: PageElement[];
}

export function readPage(html: string): ServedPage {
  const { document } = parseDocument(html);
  const all = descendants(document);
  const title = all.find((e) => e.tagName === 'title');
  return { title: title ? textOf(title) : '', contexts: all.filter((e) => attribute(e, 'data-luxel-context') !== undefined) };
}
