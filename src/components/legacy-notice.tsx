import {createContext, type ReactNode} from "react";

// 由根布局统一检查旧版环境，播放器把同一条提示放进自己的布局。
export const LegacyNotice = createContext<ReactNode>(null);
