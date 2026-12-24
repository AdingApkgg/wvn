import { IntentLink as Link } from "./intent-link";
import { brand } from "../brand";
import { useLocation } from "react-router";
import { BookOpenIcon, CompassIcon, HardDriveIcon, ChatCircleIcon, ShieldIcon, GearSixIcon, UsersIcon, TrophyIcon } from "@phosphor-icons/react";
import { useContentAccess } from "../content/client";
import { accountReturnPath, sectionFor } from "../lib/reader-experience";
import { LayoutGroup } from "motion/react";
import { Selection } from "./motion-system";
import { ThemeButton } from "./theme";

export function SiteNavigation({ preview }: { preview: boolean }) {
  const location = useLocation();
  const tab = new URLSearchParams(location.search).get("tab") ?? "library";
  const contentPage = location.pathname === "/content";
  const section = sectionFor(location.pathname, tab);
  const { enabled, access } = useContentAccess();
  const contentLabel = access.canViewRestricted ? "NSFW 已开启" : "公共浏览";
  // 链接分享的 fragment 可能含访问密钥，不得移入查询串或服务器日志。
  const contentTarget = "/content?returnTo=" + encodeURIComponent(/^\/docs\/?$/.test(location.pathname) ? "/docs" : accountReturnPath(location.pathname, location.search, location.hash));
  const links = [
    { to: "/", label: "发现", icon: CompassIcon, active: section === "discover" && !/^\/docs\/?$/.test(location.pathname) },
    { to: "/rankings", label: "排行榜", icon: TrophyIcon, active: section === "rankings" },
    { to: "/account?tab=library", label: "书架", icon: BookOpenIcon, active: section === "library" },
    { to: "/community", label: "社区", icon: UsersIcon, active: section === "community" },
    { to: "/messages", label: "消息", icon: ChatCircleIcon, active: section === "messages" },
    { to: "/account?tab=saves", label: "存档", icon: HardDriveIcon, active: section === "saves" },
    { to: "/account?tab=security", label: "设置", icon: GearSixIcon, active: section === "settings" },
  ];
  return <header className="site-header site-navigation">
    <Link className="brand" to="/" aria-label={`${brand.shortName} ${brand.translation}首页`}>
      <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M2 7 13 11v17L2 24zM30 7l-11 4v17l11-4z" fill="currentColor"/>
        <path d="m7 3 9 3.5L25 3v16l-9 3.5L7 19z" fill="var(--text-color-kumo-brand)"/>
        <path d="M16 6.5V23" stroke="var(--card)" strokeWidth="2"/>
      </svg>
      <strong>{brand.shortName}</strong><span>{brand.translation}</span>
    </Link>
    <LayoutGroup id="primary-navigation"><nav aria-label="主要导航" className="primary-navigation">
      {links.map(({ to, label, icon: Icon, active }) => <Link key={to} to={to} aria-current={active ? "page" : undefined}>
        {active && <Selection id="active-destination" />}
        <Icon size={22} aria-hidden="true" /><span className="navigation-label">{label}</span>
      </Link>)}
    </nav></LayoutGroup>
    <div className="navigation-account">
      <ThemeButton />
      {preview && <span className="preview-badge">远程预览</span>}
      {enabled && <Link to={contentPage ? location.pathname + location.search : contentTarget} className="content-mode-entry"
        data-restricted={access.canViewRestricted || undefined}
        aria-label={contentLabel} title={`${contentLabel} · ${access.eligibility === "qualified" ? "已取得资格，可管理当前会话的显示" : "查看浏览规则与测试"}`} aria-current={contentPage ? "page" : undefined}>
        <ShieldIcon size={16} aria-hidden="true" /><span className="content-mode-label">{contentLabel}</span>
        <span className="content-mode-short-label">{access.canViewRestricted ? "NSFW 开启" : "公共浏览"}</span>
        {access.eligibility === "qualified" && !access.canViewRestricted && <small>已取得资格</small>}
      </Link>}
    </div>
  </header>;
}
