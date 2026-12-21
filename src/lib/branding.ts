const RAW_LOGO_PATH = process.env.NEXT_PUBLIC_ORGANIZATION_LOGO_PATH?.trim() ?? '';
const RAW_LOGO_DARK_PATH = process.env.NEXT_PUBLIC_ORGANIZATION_LOGO_DARK_PATH?.trim() ?? '';
const RAW_LOGO_LIGHT_PATH = process.env.NEXT_PUBLIC_ORGANIZATION_LOGO_LIGHT_PATH?.trim() ?? '';
const RAW_SHOW_LOGO = (process.env.NEXT_PUBLIC_SHOW_LOGO ?? '').trim();
const RAW_LOGO_BIGGER = (process.env.NEXT_PUBLIC_LOGO_BIGGER ?? '').trim();

const isTruthyEnvValue = (value: string): boolean => /^(1|true|yes|on)$/i.test(value);

const normalizePublicAssetPath = (value: string): string => {
  if (!value) {
    return '';
  }

  return value.startsWith('/') ? value : `/${value}`;
};

export const organizationLogoPath = normalizePublicAssetPath(RAW_LOGO_PATH);
export const organizationLogoDarkPath =
  normalizePublicAssetPath(RAW_LOGO_DARK_PATH) || organizationLogoPath;
export const organizationLogoLightPath =
  normalizePublicAssetPath(RAW_LOGO_LIGHT_PATH) || organizationLogoPath;

export const shouldShowOrganizationLogo =
  isTruthyEnvValue(RAW_SHOW_LOGO) &&
  (organizationLogoPath.length > 0 ||
    organizationLogoDarkPath.length > 0 ||
    organizationLogoLightPath.length > 0);

export const shouldUseBiggerOrganizationLogo =
  shouldShowOrganizationLogo && isTruthyEnvValue(RAW_LOGO_BIGGER);
