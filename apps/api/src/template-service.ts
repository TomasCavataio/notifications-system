import { randomUUID } from "node:crypto";
import sanitizeHtml from "sanitize-html";
import { z } from "zod";
import {
  TemplateInputSchema,
  extractTemplateVariables,
  hasUnsubscribePlaceholder,
  validateTemplateSyntax,
  type TemplateVersion,
} from "@sl-notify/domain";
import { HttpError } from "./http.js";
import { latestTemplateVersion, putTemplate } from "./repository.js";

const allowedTags = [
  "a",
  "b",
  "blockquote",
  "br",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "hr",
  "img",
  "li",
  "ol",
  "p",
  "span",
  "strong",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
];

export function sanitizeTemplateHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags,
    allowedAttributes: {
      a: ["href", "title", "target", "rel"],
      img: ["src", "alt", "width", "height"],
      "*": ["style", "class"],
    },
    allowedSchemes: ["https"],
    allowedStyles: {
      "*": {
        color: [/^#[0-9a-f]{3,8}$/i, /^rgb/],
        "background-color": [/^#[0-9a-f]{3,8}$/i, /^rgb/],
        "font-size": [/^\d+(?:px|em|rem|%)$/],
        "font-weight": [/^(?:normal|bold|[1-9]00)$/],
        "text-align": [/^(?:left|right|center)$/],
        padding: [/^[\d\s.pxem%]+$/],
        margin: [/^[\d\s.pxem%]+$/],
        "border-radius": [/^\d+(?:px|em|rem|%)$/],
      },
    },
    transformTags: {
      a: (_tagName, attribs) => ({
        tagName: "a",
        attribs: { ...attribs, rel: "noopener noreferrer" },
      }),
    },
  });
}

export async function createTemplateVersion(input: unknown, actor: string): Promise<TemplateVersion> {
  const parsed = TemplateInputSchema.extend({ id: z.string().uuid().optional() }).parse(input);
  const id = parsed.id ?? randomUUID();
  const html = sanitizeTemplateHtml(parsed.html);
  const syntaxErrors = [
    ...validateTemplateSyntax(parsed.subject),
    ...validateTemplateSyntax(html),
    ...validateTemplateSyntax(parsed.text),
  ];
  if (syntaxErrors.length > 0) throw new HttpError(400, "La plantilla contiene sintaxis no permitida.", syntaxErrors);
  if (!hasUnsubscribePlaceholder(html, parsed.text)) {
    throw new HttpError(400, "La plantilla HTML y de texto deben incluir {{unsubscribe_url}}.");
  }
  const version = (await latestTemplateVersion(id)) + 1;
  const template: TemplateVersion = {
    ...parsed,
    id,
    version,
    html,
    variables: extractTemplateVariables(parsed.subject, parsed.preheader, html, parsed.text),
    createdAt: new Date().toISOString(),
    createdBy: actor,
    immutable: true,
  };
  await putTemplate(template);
  return template;
}
