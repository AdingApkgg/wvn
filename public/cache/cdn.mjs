const canonical = /^https:\/\/wvn-s3-zi0\.saop\.cc\/([0-9a-f]{64})\.bin$/;
const original = 'https://wvn-s3-zi0.saop.cc/{sha256}.bin';
export const initialCdnConfig = {
  revision: 0, defaultId: 'primary',
  lines: [
    {id:'primary', name:'主线路', enabled:true, template:'https://cdn.galgame.ing/{sha256}.bin', match:''},
  ],
};

function templateUrl(value) {
  if (typeof value !== 'string' || value.length > 512) throw Error('请填写有效的 HTTPS 地址');
  const parsed = /^(?:https:\/\/)?([a-zA-Z0-9.-]+)(\/[a-zA-Z0-9_./{}~-]+)$/.exec(value.trim());
  if (!parsed) throw Error('仅支持 HTTPS 域名和路径，请去掉端口、凭据、参数和片段');
  const host = parsed[1].toLowerCase(), path = parsed[2], labels = host.split('.');
  if (host.length > 253 || labels.length < 2 || !/^[a-z]{2,63}$/.test(labels.at(-1)) ||
      /[.](localhost|local|internal|lan|home|arpa)$/.test(host) ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    throw Error('请使用公开的 CDN 域名');
  if (!path.includes('{sha256}') || /[{}]/.test(path.replace('{sha256}', '')) ||
      path.split('/').some(part => part === '.' || part === '..') || path.includes('//'))
    throw Error('路径需包含一个 {sha256}，不能包含相对路径');
  return 'https://' + host + path;
}

// 输入只可能是固定长度的规范 CAS URL。仅允许简单分组、字符类、精确重复和至多一个变长原子。
function compileRule(rule) {
  if (typeof rule !== 'string' || rule.length > 180) throw Error('匹配正则最长 180 个字符');
  if (!rule) return null;
  const simple = rule.replace(/\\[./\-]/g,'x').replace(/\[[a-zA-Z0-9._-]+\]/g,'x');
  if (/[^a-zA-Z0-9_:/.$^()*+{}-]/.test(simple) || (simple.match(/[+*]/g) || []).length > 1 ||
      /[{}*+]/.test(simple.replace(/[a-zA-Z0-9_./-](?:\{(?:[1-9]|[1-5][0-9]|6[0-4])\}|[*+])/g,'x')))
    throw Error('正则只支持简单分组、字符类、1 到 64 次固定重复和一个 * 或 +');
  try { return new RegExp(rule); } catch { throw Error('匹配正则格式错误'); }
}

export function normalizeCdnConfig(config) {
  if (!Number.isSafeInteger(config?.revision) || config.revision < 0 || !Array.isArray(config.lines) ||
      !config.lines.length || config.lines.length > 16) throw Error('请配置 1 至 16 条线路');
  const ids = new Set(), names = new Set();
  const lines = config.lines.map(item => {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!name || name.length > 36 || /[\u0000-\u001f\u007f]/.test(name) || names.has(name))
      throw Error('线路名称需唯一，长度为 1 至 36 个字符');
    if (typeof item.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(item.id) || ids.has(item.id) ||
        typeof item.enabled !== 'boolean') throw Error('线路标识或启用状态无效');
    names.add(name); ids.add(item.id);
    compileRule(item.match);
    const template=templateUrl(item.template);
    if(item.signed!==undefined && (item.signed!=='oss-hk'||
      template!=='https://webgal.oss-cn-hongkong.aliyuncs.com/{sha256}.bin'))throw Error('签名线路配置无效');
    return {id:item.id, name, enabled:item.enabled, template, match:item.match,...(item.signed?{signed:item.signed}:{})};
  });
  if (!lines.some(x => x.enabled && x.id === config.defaultId)) throw Error('请选择已启用的默认线路');
  return {revision:config.revision, defaultId:config.defaultId, lines};
}

export function enabledCdnConfig(input) {
  const config = normalizeCdnConfig(input);
  return {...config, lines:config.lines.filter(line => line.enabled)};
}

// 不修改清单、计划 ID 或本地缓存键。仅在发出公共对象请求前选择实际地址。
export function createCdnRouter(input, preferred, fetcher = globalThis.fetch) {
  const config = enabledCdnConfig(input);
  const byId = new Map(config.lines.map(line => [line.id, {...line, regex:compileRule(line.match)}]));
  let line = byId.get(preferred) ?? byId.get(config.defaultId);
  // 签名只在本次会话的内存中复用。缓存和下载计划仍只保存原始 CAS 地址。
  const tickets=new Map();
  async function signedUrl(method,digest,expected,signal) {
    const key=method+':'+digest, now=Date.now();
    const saved=tickets.get(key);
    if(saved && saved.until>now)return saved.url;
    const receipt=await fetcher('/__wvn_cache/oss-hk/'+method+'/'+digest+'.json',{
      method:'GET',mode:'same-origin',credentials:'omit',cache:'no-store',
      redirect:'error',referrerPolicy:'no-referrer',signal});
    if(receipt.status!==200)return receipt;
    let url;
    try {url=new URL((await receipt.json()).url)} catch {throw Error('签名线路响应无效')}
    if(url.origin+url.pathname!==expected||url.username||url.password||url.hash||
        !/^[0-9a-f]{64}$/.test(url.searchParams.get('x-oss-signature')??''))throw Error('签名线路地址无效');
    if(tickets.size>=256)tickets.delete(tickets.keys().next().value);
    tickets.set(key,{url:url.href,until:now+240000});
    return url.href;
  }
  function resolve(url) {
    const result = typeof url === 'string' && canonical.exec(url);
    if (!result) throw Error('仅可分流已登记的公共 CAS 对象');
    return line.regex && !line.regex.test(url) ? url : line.template.replace('{sha256}', result[1]);
  }
  return {
    get id() { return line.id; },
    get isPrimary() { return line.template === original; },
    select(id) {
      if (!byId.has(id)) throw Error('线路未启用');
      line = byId.get(id);
    },
    resolve,
    async fetch(url, init = {}) {
      const headers = new Headers(init.headers);
      if (!['GET','HEAD'].includes(init.method ?? 'GET') || init.body != null ||
          [...headers.keys()].some(name => !['range','if-range'].includes(name))) throw Error('不允许分流此请求');
      let target=resolve(url);
      if(line.signed==='oss-hk'&&target!==url){
        target=await signedUrl(init.method??'GET',canonical.exec(url)[1],target,init.signal);
        if(typeof target!=='string')return target;
      }
      return fetcher(target, {method:init.method, headers, signal:init.signal, cache:init.cache,
        priority:init.priority, mode:'cors', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer'});
    },
  };
}
