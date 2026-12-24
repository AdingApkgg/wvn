import { Link, useSearchParams } from "react-router";
import { AccountConsumer } from "../accounts/account-consumer";
import { ChatInbox } from "../accounts/chat";
import { brand } from "../brand";
import { Button } from "../components/ui/button";
import "./messages.css";

export function headers() {
  return { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
}
export function meta() {
  return [{ title: "消息 · " + brand.title }, { name: "robots", content: "noindex,nofollow" }];
}

export default function Messages() {
  const [params] = useSearchParams();
  const to = /^[1-9]\d{0,18}$/.test(params.get("to") ?? "") ? params.get("to")! : "";
  const back = "/messages" + (to ? "?to="+to : "");
  return <AccountConsumer>{account => {
    if (account.me?.user.uid) {
      return <ChatInbox key={account.me.binding+":"+to} uid={account.me.user.uid} to={to} account={account}/>;
    }
    return <main className="container messages-page">
      <div className="chat-placeholder">
        <h1>消息</h1>
        {account.loading ? <p role="status">正在确认登录状态…</p> : account.error ?
          <><p role="alert">{account.error}</p><Button onClick={async()=>{
            if(await account.refresh())account.setError("");
          }}>重试</Button></> :
          <><p>登录后可以发起私聊、创建群组和查看邀请。</p>
            <Button asChild><Link to={"/account?returnTo="+encodeURIComponent(back)}>登录后继续</Link></Button></>}
      </div>
    </main>;
  }}</AccountConsumer>;
}
