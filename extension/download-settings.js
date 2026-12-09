export function validateDownloadFolder(value) {
  if (
    typeof value !== "string" ||
    value.length > 240 ||
    /[\\:*?"<>|\x00-\x1f]/.test(value) ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    (value &&
      value
        .split("/")
        .some(
          (part) =>
            !part.trim() || part === "." || part === ".." || /[. ]$/.test(part),
        ))
  ) {
    throw new Error("请输入下载目录内的相对子目录，不能包含 .. 或绝对路径");
  }
  return value;
}

export function registerDownloadDirectory(api) {
  api.downloads.onDeterminingFilename.addListener((item, suggest) => {
    if (item.byExtensionId !== api.runtime.id) return;
    void api.storage.local
      .get("downloadSubdirectory")
      .then(
        ({ downloadSubdirectory = "" }) => {
          const folder = validateDownloadFolder(downloadSubdirectory);
          const filename =
            item.filename.replaceAll("\\", "/").split("/").pop() || "download";
          suggest({
            filename: folder ? folder + "/" + filename : filename,
            conflictAction: "uniquify",
          });
        },
        () => suggest(),
      )
      .catch(() => suggest());
    return true;
  });
  api.downloads.onChanged.addListener((change) => {
    if (change.state?.current !== "complete") return;
    void (async () => {
      const [item] = await api.downloads.search({ id: change.id });
      const { downloadSubdirectory = "" } = await api.storage.local.get(
        "downloadSubdirectory",
      );
      if (!item || item.byExtensionId !== api.runtime.id) return;
      const directory = item.filename
        .replaceAll("\\", "/")
        .split("/")
        .slice(0, -1)
        .join("/");
      const suffix = downloadSubdirectory ? "/" + downloadSubdirectory : "";
      if (!suffix || directory.endsWith(suffix)) {
        await api.storage.local.set({
          downloadBaseDirectory: suffix
            ? directory.slice(0, -suffix.length)
            : directory,
        });
      }
    })().catch(console.error);
  });
}
