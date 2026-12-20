export const supportedAppearances = ['default', 'soft', 'slate', 'linen', 'harbor', 'writer'] as const;
export type AppAppearance = (typeof supportedAppearances)[number];

export function resolveAppearance(value: string | undefined): AppAppearance {
  const configured = value?.trim().toLowerCase();
  return supportedAppearances.find((appearance) => appearance === configured) ?? 'default';
}

export function getDeploymentAppearance(): AppAppearance {
  return resolveAppearance(process.env.APP_APPEARANCE);
}
