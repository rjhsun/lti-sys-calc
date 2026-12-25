import { convertLatexToSpeakableText } from 'mathlive';

/** A formula in words, for screen readers. */
export function spokenText(latex: string): string {
  try {
    return convertLatexToSpeakableText(latex)
      .replace(/<[^>]*>/g, ' ').replace(/'(\w)'/g, '$1').replace(/\s+/g, ' ').replace(/ ?\.( \.)+/g, '.').trim();
  } catch {
    return latex;
  }
}
