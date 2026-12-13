export const saveWarning = '云存档使用公开存储。任何拿到文件直链的人都能下载，无需登录。请勿在游戏中填写或上传真实姓名、联系方式、密码等敏感信息。';
export const saveRetention = '不同账号上传内容完全相同的文件只存一份。删除备份或撤回分享后，文件直链仍可能有效。';

export function SaveStorageNotice() {
  return (
    <aside aria-label="云存档公开存储提示" className="space-y-1 rounded border p-3 text-sm">
      <p><strong>上传前请检查存档内容</strong></p>
      <p>{saveWarning}</p>
      <p>{saveRetention} 只想自己保管时，请选择本机保存或导出。</p>
    </aside>
  );
}
