export type Pilot = Readonly<{id:string;workId:string;slot:number;versionId:string;title:string;directory:string;legacySave:string;route:string;engine:string;converted?:true;registeredEngineRelease?:{id:string;kind:'ONS';mode:'factory';files:{path:string;sha256:string}[];sourceCapability:'source-build';sourceCommit:string;sdk:string};runtimeSHA256?:string;engineFiles?:Readonly<Record<string,string>>}>;
export const pilots: readonly Pilot[];
export function findPilot(id:string): Pilot | undefined;
