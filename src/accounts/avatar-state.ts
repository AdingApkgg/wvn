import type { OwnProfileEnhancement } from '../api/contracts/profile-enhancements';

/** 头像自身只递增一次 revision；其他写入不能让旧展示草稿取得新的并发凭据。 */
export function applyAvatarResult(current:OwnProfileEnhancement|null,next:OwnProfileEnhancement):{settings:OwnProfileEnhancement;conflict:boolean}{
  if(!current)return {settings:next,conflict:false};
  const conflict=next.revision!==current.revision+1;
  return {settings:{...current,avatar:{...next.avatar,preset:current.avatar.preset},revision:conflict?current.revision:next.revision},conflict};
}
