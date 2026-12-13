// 从已核对的发行版本固定公钥，绝不从待验签的目录里临时选择公钥。
export const catalogOptions = {
  catalogUrl: 'https://wg.saop.cc/assets/wvn-player/catalog/v1/catalog.json',
  publicKey: {"kty":"EC","crv":"P-256","x":"51wsOj4SKoeVwCJzfHgkCHfOpCzNWLTWym9Bu9B9Euc","y":"WAJDQR5-fk83DJ4LqiWCZxuR4XE2XXVQ9nX4rfQkkhw"},
  assetOrigins: ['https://wvn-s3-zi0.saop.cc'],
  runtimeBase: new URL('./player/', import.meta.url).pathname,
  profileKey: 'example-local-guest',
  mode: 'demand',
};

// 宿主决定展示哪些版本。用自有作品映射替换这里，避免同一作品误选语言或版本。
export const editions = [
  {vndb: 'v49795', versionId: 'legacy-512eb028c2f298f534d2de34'},
  {vndb: 'v4', versionId: 'legacy-a1a835ec6184bfd5142f454f'},
];
