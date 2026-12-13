// 仅兼容已核验原包中五个音频的文件系统名字；不会把这些名字用作HTTP路径。
const identity={"id": "ons-v24-conv-20261125-r8", "versionId": "567c3860-a3b1-480d-9a2e-bd549109a058"};
const audio=new Map([["voice/05/3100012\u007f3.ogg", {"sha256": "616d20b834b063dbb63e50a4094a17da7357334441bc0792fcf6d8734a1b90c7", "bytes": 17265}], ["voice/11/4200132\u007f8.ogg", {"sha256": "0cb1a3ca1b35430e17d647ef9b4679f0183ffe46e2a0dfc9ce32c1e283ab4756", "bytes": 54370}], ["voice/13/4040024\u007f5.ogg", {"sha256": "d986148940739dc7eacf37bbb58f7ead426b03b0efcc2af90ba95aa1931f0f89", "bytes": 19803}], ["voice/18/1180017\u007f2.ogg", {"sha256": "3927ba7e072c298ab4ead90a7880f59c0c53b3214e5e49e663370c75745d0680", "bytes": 43943}], ["voice/34/3100012\u007f3.ogg", {"sha256": "26860c823fa0b8983e2723f9125710adcdf3f005aa7951e03e8acd3862bc44ac", "bytes": 17265}]]);
export function isAuditedLegacyAudioPath(entry,path){return entry?.id===identity.id&&entry?.versionId===identity.versionId&&typeof path==='string'&&audio.has(path);}
export function isAuditedLegacyAudioResource(entry,row){
 if(!isAuditedLegacyAudioPath(entry,row?.path))return false;
 const expected=audio.get(row.path);
 return row.sha256===expected.sha256&&row.bytes===expected.bytes&&row.contentType==='audio/ogg'&&row.url==='https://objects.wvn.invalid/'+expected.sha256+'.bin';
}
