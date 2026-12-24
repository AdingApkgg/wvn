import type { ReaderAccount } from "../accounts/account-consumer";
import type { CatalogItem } from "../accounts/library.server";
export type CommunityProps = {
  account: ReaderAccount;
  works: CatalogItem[];
  admin: boolean;
  workId: string;
  versionId: string;
};
export type ReleaseDate = {work:string, version:string|null, day:string};
