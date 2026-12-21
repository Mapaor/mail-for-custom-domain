'use client';

import { useState } from 'react';
import MobileMenuContext from '@/components/MobileMenuContext';

type MobileMenuProviderProps = {
  children: React.ReactNode;
};

export default function MobileMenuProvider({ children }: MobileMenuProviderProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <MobileMenuContext.Provider value={{
      isOpen,
      open: () => setIsOpen(true),
      close: () => setIsOpen(false),
    }}>
      {children}
    </MobileMenuContext.Provider>
  );
}
