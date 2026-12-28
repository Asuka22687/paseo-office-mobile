// Draws the table of this page as a picture and hands it over in base64. The browser lays it out, and it is drawn by way of an SVG that holds it.
const say = message => window.parent.postMessage(message, "*");
/** The longest side a canvas may have, how many dots a phone has memory for, and what Paseo lets a page say at once. */
const SIDE = 16000, DOTS = 30e6, SAID = 4e6;

function draw() {
  const paper = document.getElementById("paper"), columns = paper.querySelectorAll("th").length;
  paper.style.maxWidth = Math.max(960, columns * 160) + "px";
  // A little more than it takes: in the picture letters can be a hair wider, and a word would go to the next line.
  const width = Math.ceil(paper.getBoundingClientRect().width) + columns * 2;
  paper.style.maxWidth = "none";
  paper.style.width = width + "px";
  const height = Math.ceil(paper.getBoundingClientRect().height), page = new XMLSerializer().serializeToString(paper);
  let scale = Math.min(2, SIDE / Math.max(width, height), Math.sqrt(DOTS / (width * height)));
  const image = new Image();
  image.onerror = () => say({ error: "drawing" });
  image.onload = () => {
    try {
      for (;; scale *= 0.7) {
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        const png = canvas.toDataURL("image/png").split(",")[1];
        if (png.length < SAID) return say({ png });
      }
    } catch (error) { say({ error: String(error) }); }
  };
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}"><foreignObject width="${width}" height="${height}">${page}</foreignObject></svg>`);
}
draw();
