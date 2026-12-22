// What an Azure Monitor connection is made of: the clouds it can be in, the workspace and tables it reads, and
// the APIs those stand for. The hosts are fixed here; no setting names one, since requests carry the person's token.

/** The Azure clouds whose Log Analytics API is documented. */
export type AzureCloud = 'public' | 'usgov' | 'china';

export interface AzureCloudInfo {
  /** The cloud's name, as the form and messages say it. */
  label: string;
  /** The Log Analytics query API. */
  api: string;
  /** The scope a token for that API is asked with. */
  scope: string;
  /** The value of VS Code's `microsoft-sovereign-cloud.environment` setting that signs in to this cloud. */
  environment?: string;
}

export const AZURE_CLOUDS: Readonly<Record<AzureCloud, AzureCloudInfo>> = {
  public: {
    label: 'Azure',
    api: 'https://api.loganalytics.azure.com',
    // The API answers on a newer host name, but its tokens are still for this one.
    scope: 'https://api.loganalytics.io/.default',
  },
  usgov: {
    label: 'Azure US Government',
    api: 'https://api.loganalytics.us',
    scope: 'https://api.loganalytics.us/.default',
    environment: 'USGovernment',
  },
  china: {
    label: 'Azure China',
    api: 'https://api.loganalytics.azure.cn',
    scope: 'https://api.loganalytics.azure.cn/.default',
    environment: 'ChinaCloud',
  },
};

export function isAzureCloud(value: unknown): value is AzureCloud {
  return typeof value === 'string' && Object.hasOwn(AZURE_CLOUDS, value);
}

/** The tables a connection searches when it names none: Application Insights, and Kubernetes container logs. */
export const AZURE_TABLES: readonly string[] = ['AppTraces', 'AppExceptions', 'AppRequests', 'ContainerLogV2'];
/** The most tables one connection searches. */
export const MAX_AZURE_TABLES = 20;

/** Whether text is a GUID, as workspace and directory ids are. */
export function isGuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/** Whether text can be the name of a Log Analytics table, such as `AppTraces` or `Checkout_CL`. */
export function isAzureTable(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value);
}

/** The table names in a list, one a line or between commas, each once. */
export function azureTables(typed: string): string[] {
  return [...new Set(typed.split(/[\s,]+/).filter(Boolean))];
}
