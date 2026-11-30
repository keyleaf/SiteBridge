export function createCardDragPreview(event, name) {
  const preview = document.createElement("div");
  preview.className = "card-drag-preview";
  preview.setAttribute("aria-hidden", "true");
  preview.setAttribute("inert", "");
  const content = document.createElement("div");
  content.className = "card-drag-preview-content";
  const icon = event.currentTarget.querySelector(".card-title .el-icon");
  if (icon) content.append(icon.cloneNode(true));
  const title = document.createElement("span");
  title.textContent = name;
  content.append(title);
  preview.append(content);
  document.body.append(preview);
  const movePreview = (e) => {
    preview.style.left =
      Math.max(
        8,
        Math.min(window.innerWidth - preview.offsetWidth - 8, e.clientX + 16),
      ) + "px";
    preview.style.top =
      Math.max(
        8,
        Math.min(window.innerHeight - preview.offsetHeight - 8, e.clientY + 16),
      ) + "px";
  };
  movePreview(event);
  // Suppress Chrome's opaque native image; render the translucent preview ourselves.
  const image = document.createElement("canvas");
  image.width = image.height = 1;
  Object.assign(image.style, { position: "fixed", left: "-10000px", top: "0" });
  document.body.append(image);
  event.dataTransfer.setDragImage(image, 0, 0);
  const clear = () => {
    preview.remove();
    image.remove();
    document.removeEventListener("dragover", movePreview, true);
    document.removeEventListener("drop", clear, true);
    document.removeEventListener("dragend", clear, true);
  };
  document.addEventListener("dragover", movePreview, true);
  document.addEventListener("drop", clear, true);
  document.addEventListener("dragend", clear, true);
  return clear;
}
