import { ElMessageBox } from "element-plus";

export async function requestTransferPassword(t, label, creating = false) {
  const options = {
    inputType: "password",
    confirmButtonText: t("确认"),
    cancelButtonText: t("取消"),
  };
  const { value } = await ElMessageBox.prompt(
    t(creating ? "密码至少 8 个字符" : label),
    t(label),
    {
      ...options,
      inputValidator: (value) =>
        !!value && value.length <= 256 && (!creating || value.length >= 8),
      inputErrorMessage: t("请输入有效的密码"),
    },
  );
  if (creating) {
    await ElMessageBox.prompt(t("再次输入密码"), t(label), {
      ...options,
      inputValidator: (confirmation) => confirmation === value,
      inputErrorMessage: t("两次输入的密码不一致"),
    });
  }
  return value;
}
