import { BillerProtocolError } from './biller-adapter';

/** Minimal XML helpers for AquaCo's fixed SOAP-style messages. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Text of the first <name>...</name> element, or undefined. */
export function xmlValue(xml: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match ? unescapeXml(match[1].trim()) : undefined;
}

export function requireXmlValue(xml: string, name: string): string {
  const value = xmlValue(xml, name);
  if (value === undefined) throw new BillerProtocolError(`Missing <${name}> in reply`);
  return value;
}

export function soapEnvelope(operation: string, fields: Record<string, string>): string {
  const body = Object.entries(fields)
    .map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><Envelope><Body><${operation}>${body}</${operation}></Body></Envelope>`;
}
