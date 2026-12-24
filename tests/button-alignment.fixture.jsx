import React from 'react';
import {createRoot} from 'react-dom/client';
import { FingerprintIcon, ArrowUpIcon, ArrowDownIcon, XIcon, PlusIcon, TrashIcon, PlayIcon, SlidersHorizontalIcon, SunIcon, ArrowLineUpIcon, BookOpenIcon } from "@phosphor-icons/react";
import {Button} from '../src/components/ui/button';
import '../src/styles.css';
import '../src/ui-system.css';
import '../src/dashboard.css';
import '../src/kumo.css';
import '../src/template.css';
import '../src/ons/reader.css';

import { Tabs, TabsContent } from '../src/components/ui/tabs';
import { DisclosureRoot, DisclosureTitle, DisclosurePanel } from '../src/components/ui/accordion';
import { useActionConfirmation } from '../src/components/confirm-action';
import { Card, CardTitle, CardContent, CardHeader, CardDescription } from '../src/components/ui/card';
import { NativeSelect } from '../src/components/ui/native-select';
import { Input } from '../src/components/ui/input';

function Components() {
  const { ask, dialog } = useActionConfirmation();
  const [result, setResult] = React.useState('');
  const [disabled, setDisabled] = React.useState(false);
  return <main className="wvn-app">
    <Card>
      <CardHeader><CardTitle>作品管理</CardTitle><CardDescription>验证未提交的草稿</CardDescription></CardHeader>
      <CardContent>
        <Tabs label="管理内容" items={[
          {value:'edit',label:'作品与版本'}, {value:'source',label:'来源与映射'}, {value:'review',label:'验证报告'},
          {value:'runtime',label:'引擎与 SDK'}, {value:'rating',label:'内容分类'}
        ]} disabled={disabled}>
          <TabsContent value="edit" forceMount>
            <DisclosureRoot defaultOpen>
              <DisclosureTitle>编辑作品</DisclosureTitle>
              <DisclosurePanel>
                <form className="space-y-3" onSubmit={e=>{e.preventDefault();setResult(new FormData(e.currentTarget).get('engine'))}}>
                  <Input aria-label="草稿" name="draft" />
                  <NativeSelect aria-label="引擎" name="engine"><option>ONS</option><option>RenPy</option></NativeSelect>
                  <Button>保存</Button>
                </form>
              </DisclosurePanel>
            </DisclosureRoot>
          </TabsContent>
          <TabsContent value="source">数据源</TabsContent>
          <TabsContent value="review">报告</TabsContent>
          <TabsContent value="runtime">引擎</TabsContent>
          <TabsContent value="rating">分类</TabsContent>
        </Tabs>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={()=>setDisabled(!disabled)}>锁定切换</Button>
          <Button type="button" variant="destructive" onClick={async e=>{
            const answer=await ask("放弃草稿？","未保存的内容会丢失。","确认放弃",e.currentTarget);
            setResult(answer?"已确认":"已取消");
          }}>放弃草稿</Button>
        </div>
        <output>{result}</output>
        {dialog}
      </CardContent>
    </Card>
  </main>;
}

createRoot(document.querySelector('#app')).render(location.hash==='#components'?<Components/>:<>
  <div style={{display:'flex',flexWrap:'wrap',gap:10,alignItems:'center',margin:16}}>
    <Button data-probe="up" shape="square" size="sm" variant="outline"><ArrowUpIcon size={16}/></Button>
    <Button data-probe="down" shape="square" size="sm" variant="outline" disabled><ArrowDownIcon size={16}/></Button>
    <Button data-probe="trash" shape="square" size="sm" variant="ghost"><TrashIcon size={16}/></Button>
    <Button data-probe="close" shape="square" variant="ghost"><XIcon size={18}/></Button>
    <Button data-probe="link" shape="square" asChild><a href="#test"><PlusIcon/></a></Button>
    <Button data-probe="tiny" shape="square" size="xs" variant="outline"><XIcon/></Button>
    <Button data-probe="large" shape="square" size="lg" variant="outline"><PlusIcon/></Button>
    <Button data-probe="wide" className="w-full"><FingerprintIcon/>使用通行密钥登录</Button>
    <Button data-probe="add" variant="outline"><PlusIcon size={15}/>添加线路</Button>
    <Button data-probe="play"><PlayIcon size={16}/><span>开始游玩</span></Button>
    <Button data-probe="trailing" variant="secondary"><span>下一页</span><ArrowDownIcon size={18}/></Button>
  </div>
  <div className="site-navigation" style={{position:'relative',inset:'auto',width:'auto',height:'auto'}}>
    <div className="navigation-account">
      <Button data-probe="theme" className="theme-control" variant="ghost"><SunIcon/><span className="theme-label">浅色</span></Button>
    </div>
  </div>
  <div className="reader-shell reader-playview" data-phase="playing" style={{position:'relative',inset:'auto',height:94,minHeight:0}}>
    <div className="reader-heading">
      <div className="reader-toolbar">
        <Button data-probe="tools" variant="ghost" shape="square" className="reading-tools-open"><BookOpenIcon size={18}/></Button>
        <Button data-probe="settings" variant="ghost" aria-label="加载设置"><SlidersHorizontalIcon size={18}/><span className="reader-action-label">加载设置</span></Button>
      </div>
      <Button data-probe="fold" className="reader-fold" variant="ghost"><ArrowLineUpIcon size={18}/></Button>
    </div>
  </div>
</>);
