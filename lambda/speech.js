'use strict';

// Turns Claude's text into something Alexa can read aloud safely.
// Removes Markdown, URLs and citation leftovers, and escapes SSML special characters.
function toSpeech(text) {
  let out = String(text || '');
  out = out.replace(/```[\s\S]*?```/g, ' ');             // code blocks
  out = out.replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1');  // [label](url) -> label
  out = out.replace(/https?:\/\/\S+/g, '');               // bare URLs
  out = out.replace(/^\s{0,3}#{1,6}\s*/gm, '');           // headings
  out = out.replace(/^\s*[-*•]\s+/gm, '');                // bullet markers
  out = out.replace(/^\s*\d+\.\s+/gm, '');                // numbered list markers
  out = out.replace(/[*_`~]+/g, '');                      // emphasis markers
  out = out.replace(/\s*\n+\s*/g, ' ');                   // line breaks -> spaces
  out = out.replace(/\s{2,}/g, ' ').trim();
  return escapeSsml(out);
}

function escapeSsml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Alexa caps output speech at 8000 characters; stay well below and cut at a sentence end.
function limitLength(text, max = 6000) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return lastStop > 0 ? cut.slice(0, lastStop + 1) : cut;
}

module.exports = { toSpeech, escapeSsml, limitLength };
