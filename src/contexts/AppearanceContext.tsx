'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { AppAppearance } from '@/lib/appearance';

type AppearanceContextValue = { appearance: AppAppearance };

const AppearanceContext = createContext<AppearanceContextValue | undefined>(undefined);

export function AppearanceProvider({ appearance, children }: {
  appearance: AppAppearance;
  children: ReactNode;
}) {
  return (
    <AppearanceContext.Provider value={{ appearance }}>
      {children}
    </AppearanceContext.Provider>
  );
}

export function useAppearance(): AppearanceContextValue {
  const appearance = useContext(AppearanceContext);
  if (appearance === undefined) {
    throw new Error('useAppearance must be used within an AppearanceProvider');
  }
  return appearance;
}
