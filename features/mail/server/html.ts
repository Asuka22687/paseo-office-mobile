/**
 * Turns a message's HTML into one page for the app's HtmlFrame. The frame already forbids network
 * access and navigation; this leaves out the message's own scripts and adds a small one that reports
 * link presses, asks for the inline pictures and fits wide messages to narrow screens.
 */

import { imageGestures } from "../image-gestures";

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text as HTML that keeps its line breaks and its blanks, of which HTML makes one, for a reply or a new message. */
export function textToHtml(text: string): string {
  const body = escapeHtml(text).replace(/\t/g, "    ").replace(/^ | (?= )/gm, "&nbsp;").replace(/\r?\n/g, "<br>");
  return `<div style="font-family:'Malgun Gothic',sans-serif;font-size:10pt">${body}</div><br>`;
}

/** Not shown, together with what is inside. An opening one that never closes is left out alone. */
const HIDDEN = new Set(["script", "iframe", "object", "applet", "frameset", "title", "xml", "template", "noscript", "noframes", "noembed"]);
/** Never written. The text around them stays. An animation could change an address after it was checked, and a `use` runs the scripts of a drawing in its address (Chrome before 119). */
const DROPPED = new Set([...HIDDEN, "html", "head", "body", "style", "embed", "frame", "meta", "base", "link", "animate", "set", "use"]);
/** Written as something harmless: a form cannot be sent, and `main` is the page's own. The others would take the page's script as text. */
const INSTEAD: Record<string, string> = { form: "div", main: "div", textarea: "pre", xmp: "pre", plaintext: "pre" };

const MARKUP = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<[!?][^>]*(?:>|$)|<(\/?)([a-z][^\s\/>]*)|</gi;
/** The next attribute as browsers read it, or the end of the tag: a quote counts only after "=". */
const ATTRIBUTE = /([\s\/]*)(?:>|([^\s\/>][^\s\/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>][^\s>]*)))?)/y;

/** An address as browsers read it: characters written as numbers or names, and blanks inside it. */
const addressOf = (value: string) => !/[&\0-\x20]/.test(value) ? value : value
  .replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (_, hex?: string, decimal?: string) => String.fromCharCode(hex ? parseInt(hex, 16) : Number(decimal)))
  .replace(/&colon;/gi, ":").replace(/&(?:tab|newline);|[\0-\x20]/gi, "");

export const normalizeCid = (cid: string) => cid.trim().replace(/^<|>$/g, "").toLowerCase();

/** The numbers of the attachments that are inline pictures, by content ID. */
export type InlineImages = Map<string, number>;

/**
 * Writes the message anew, so that every "<" in the result begins a tag made here: known to be harmless, without
 * event handlers or addresses that run something, and with its values in quotes. It reads the message once, since
 * this runs in the daemon and a message may be made to take long.
 */
function rewrite(html: string, images: InlineImages) {
  let body = "", styles = "", bodyStyle = "", at = 0;
  /** Outlook writes the same few tags thousands of times. */
  const known = new Map<string, string>();
  /** Closing tags that do not come any more. */
  const missing = new Set<string>();
  const closing = (name: string) => {
    if (missing.has(name)) return;
    // One without its ">" takes in all that is left. Looked for in vain, it would be from each of many of them.
    const end = new RegExp(`</${name}\\b[^>]*(?:>|$)`, "gi");
    end.lastIndex = at;
    const found = end.exec(html);
    if (!found) missing.add(name);
    return found ?? undefined;
  };
  const picture = (cid: string) => {
    // Some write the name of the picture itself in percents.
    const index = images.get(normalizeCid(cid));
    try { cid = decodeURIComponent(cid); } catch { /* Left as written. */ }
    return index ?? images.get(normalizeCid(cid));
  };
  /** The pictures come later, one by one: each may be large, and the text need not wait for them. The page's script puts them in their places. */
  const embed = (value: string) => value.replace(/cid:([^"'\s)>&]+)>?/gi, (match, cid: string) => { const index = picture(cid); return index ? `cid:paseo-${index}` : match; });
  const attributeOf = (tag: string, name: string, value: string | undefined) => {
    // By its name a picture would take the place of `document.body` and the like.
    if (!/^(?!on|data-picture$)[a-z_][\w:.-]*$/.test(name) || tag === "img" && name === "name") return "";
    if (value === undefined) return " " + name;
    if (/^[\w #%.,-]*$/.test(value)) return ` ${name}="${value}"`;
    const address = /^data:image\//i.test(value) ? "" : addressOf(value);
    if (/^(?:javascript|vbscript|data:text)/i.test(address)) value = "#";
    if (tag === "img" || tag === "source") {
      // The frame cannot fetch outside pictures; a broken-image icon in their place looks worse
      // than nothing, and it also avoids read-tracking pixels.
      if (name === "src" && /^(?:https?:|\/\/)/i.test(address)) return ' data-blocked="1"';
      if (name === "srcset" && /(?:^|[\s,])(?:https?:|\/\/)/i.test(value)) return "";
    }
    if (tag === "img" && name === "src") {
      const index = picture(/^\s*cid:([^"'\s)>&]+)/i.exec(value)?.[1] ?? "");
      if (index) return ` data-picture="${index}"`;
    }
    return ` ${name}="${(images.size ? embed(value) : value).replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`;
  };

  for (let part; (MARKUP.lastIndex = at, part = MARKUP.exec(html)); ) {
    body += html.slice(at, part.index);
    at = MARKUP.lastIndex;
    const [all, slash, written] = part;
    if (all === "<") body += "&lt;";
    if (!written) continue;
    const source = html.slice(part.index, html.indexOf(">", at) + 1), before = known.get(source);
    if (before !== undefined) {
      body += before;
      at = part.index + source.length;
      continue;
    }
    const tag = written.toLowerCase();
    let attributes = "";
    const look = { bgcolor: "", text: "", style: "" };
    for (;;) {
      ATTRIBUTE.lastIndex = at;
      const next = ATTRIBUTE.exec(html);
      at = next ? ATTRIBUTE.lastIndex : html.length;
      if (!next?.[2]) {
        if (next?.[1].endsWith("/")) attributes += " /";
        break;
      }
      const name = next[2].toLowerCase(), value = next[3] ?? next[4] ?? next[5];
      // A browser makes an <img> of <image>.
      if (tag !== "body") attributes += attributeOf(tag === "image" ? "img" : tag, name, value);
      else if (name === "style") look.style ||= embed(value ?? "").replace(/"/g, "'").replace(/</g, "&lt;");
      else if ((name === "bgcolor" || name === "text") && /^#?[0-9a-z]+$/i.test(value ?? "")) look[name] ||= `${name === "text" ? "color" : "background"}:${value.replace(/^[0-9a-f]{6}$/i, "#$&")}`;
    }
    // Only the first one that has any: that of a mail quoted below would color what was written above it.
    bodyStyle ||= Object.values(look).filter(Boolean).join(";");
    const end = !slash && (tag === "style" || HIDDEN.has(tag)) ? closing(tag) : undefined;
    if (end) {
      // A style must not end the frame's own style block or reach outside the message.
      if (tag === "style") styles += html.slice(at, end.index).replace(/<!--|-->/g, "").replace(/</g, "\\3c ").replace(/(^|[\s,;}{]|\*\/)(?:html(?:\s*>\s*|\s+)body|html|body)(?=[\s,{.:#[>+~])/gi, "$1#mail");
      at = end.index + end[0].length;
    } else if (!DROPPED.has(tag) && /^[a-z][\w:.-]*$/.test(tag)) {
      const clean = `<${slash}${INSTEAD[tag] ?? tag}${slash ? "" : attributes}>`;
      body += clean;
      if (at === part.index + source.length) known.set(source, clean);
    }
  }
  return { body: body + html.slice(at), styles, bodyStyle };
}

const BASE_STYLE = `
html,body{margin:0;padding:0;background:#ffffff;color:#1f1f1f}
#mail{display:block;padding:14px 16px 32px;font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif;font-size:14px;line-height:1.45;word-wrap:break-word;overflow-wrap:anywhere;transform-origin:0 0}
#mail img{-webkit-touch-callout:none;max-width:100%;height:auto}
/* Outlook sets both axes in inches. When the pane caps the width, an
   inline height must not stretch the image. Keep height-only icons alone. */
#mail img[width],#mail img[style*="width" i]{max-width:100%!important;height:auto!important;aspect-ratio:auto!important}
#mail img[data-blocked]{display:none}
#mail pre.plain{white-space:pre-wrap;font-family:inherit;margin:0}
#mail table{border-collapse:collapse}
#mail pre{overflow-x:auto}
/* A table that lays out the letter gives up its width, one with figures is moved sideways. Its width must not count in the cell around it. */
#mail table.paseo-flow{width:100%!important;max-width:100%!important}
#mail table.paseo-flow>*>tr>td{width:auto!important}
#mail .paseo-wide{width:0;min-width:100%;overflow-x:auto}
#mail blockquote{margin-left:8px;padding-left:8px;border-left:2px solid #c8c8c8}
`;

const SCRIPT = `
(function(){
  var post=function(m){try{window.parent.postMessage(m,'*')}catch(e){}};
  document.addEventListener('click',function(e){
    var a=e.target&&e.target.closest?e.target.closest('a,area'):null;
    if(!a)return;
    // As a browser reads it.
    var href=(a.getAttribute('href')||'').replace(/[\\t\\r\\n]/g,'').trim();
    e.preventDefault();
    if(/^(https?:|mailto:)/i.test(href))post({type:'link',href:href});
  },true);
  var mail=document.getElementById('mail');
  // How wide it may be. Who reads larger has it zoomed, and what is measured inside is without that.
  var across=function(){return document.documentElement.clientWidth/(parseFloat(getComputedStyle(mail).zoom)||1)};
  var layout=function(table){
    // With tables inside, a row of a few words may be the links of a letter. More of them are figures, which would break in the middle.
    var nested=!!table.querySelector('table'),words=function(cell){return !nested||!cell.querySelector('table')&&!!cell.textContent.trim()};
    for(var i=0;i<table.rows.length;i++)if([].filter.call(table.rows[i].cells,words).length>(nested?5:2))return false;
    return true;
  };
  // Shrinking the whole letter for one wide table left its text at five pixels on a phone.
  var fit=function(){
    mail.style.zoom='';
    mail.querySelectorAll('.paseo-flow').forEach(function(t){t.classList.remove('paseo-flow')});
    var width=across(),style=getComputedStyle(mail);
    var room=mail.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
    // Each round measures everything first: a letter may hold hundreds of tables, and one inside another is known only after it.
    for(var round=0,found=width/mail.scrollWidth<0.85;found&&round<4;round++){
      found=[].filter.call(mail.querySelectorAll('table:not(.paseo-flow)'),function(t){return t.offsetWidth>room+1&&!t.closest('.paseo-wide')});
      found.forEach(function(t){
        if(layout(t))return t.classList.add('paseo-flow');
        var box=document.createElement('div');
        box.className='paseo-wide';
        t.parentNode.insertBefore(box,t);
        box.appendChild(t);
      });
      found=found.length;
    }
    var content=mail.scrollWidth;
    if(content>width+4)mail.style.zoom=String(Math.max(0.35,document.documentElement.clientWidth/content));
  };
  window.addEventListener('resize',fit);
  window.addEventListener('load',fit);
  fit();
  // A logo under every answer of a thread is asked for once.
  var pictures=[].slice.call(document.querySelectorAll('[data-picture]')),wanted=[],parts={},MARK=/cid:paseo-([0-9]+)/g;
  var want=function(_,index){if(wanted.indexOf(+index)<0)wanted.push(+index);return _};
  pictures.forEach(function(img){
    want('',img.getAttribute('data-picture'));
    var width=parseFloat(img.getAttribute('width')),height=parseFloat(img.getAttribute('height'));
    // Its place is kept, so that the text does not move under who reads it.
    if(width&&height)img.style.setProperty('aspect-ratio',width+'/'+height,'important');
  });
  var places=[];
  ['src','background','style','srcset'].forEach(function(name){
    document.querySelectorAll('['+name+'*="cid:paseo-"]').forEach(function(at){places.push([at,name]);at.getAttribute(name).replace(MARK,want)});
  });
  window.addEventListener('message',function(e){
    var m=e.data,index=m&&m.index,url;
    if(!m||m.type!=='picture')return;
    url=parts[index]=(parts[index]||'')+m.data;
    if(m.more)return;
    delete parts[index];
    pictures.forEach(function(img){
      if(+img.getAttribute('data-picture')!==index)return;
      img.onload=img.onerror=function(){img.style.removeProperty('aspect-ratio');if(mail.scrollWidth>across()+4)fit()};
      // One that cannot be shown leaves the mark that a browser has for it.
      img.src=url||'data:,';
    });
    if(url)places.forEach(function(place){place[0].setAttribute(place[1],place[0].getAttribute(place[1]).replace(MARK,function(mark,other){return +other===index?url:mark}))});
  });
  if(wanted.length)post({type:'pictures',wanted:wanted});
})();
`;

/** A whole page for the frame, from the message's HTML or, when it has none, its plain text. */
export function mailPage(html: string, text: string, images: InlineImages): string {
  const { body, styles, bodyStyle } = html.trim() ? rewrite(html, images) : { body: `<pre class="plain">${escapeHtml(text)}</pre>`, styles: "", bodyStyle: "" };
  return `<style>${BASE_STYLE}</style>` + (styles && `<style>${styles}</style>`) +
    // Not a div: messages often close one more than they opened.
    `<main id="mail"${bodyStyle && ` style="${bodyStyle}"`}>${body}</main>` +
    `<script>${imageGestures}${SCRIPT}</script>`;
}
