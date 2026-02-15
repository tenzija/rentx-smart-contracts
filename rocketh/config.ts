import type { UserConfig } from "rocketh/types";

// Named accounts (customize as you like)
export const config = {
  accounts: {
    deployer: { default: 0 },
    admin: { default: 0 },
  },
  data: {},
} as const satisfies UserConfig;

// Extensions you want available inside deploy scripts
import * as deployExtension from "@rocketh/deploy";
import * as readExecuteExtension from "@rocketh/read-execute";

const extensions = {
  ...deployExtension,
  ...readExecuteExtension,
};

export { extensions };

type Extensions = typeof extensions;
type Accounts = typeof config.accounts;
type Data = typeof config.data;

export type { Extensions, Accounts, Data };
