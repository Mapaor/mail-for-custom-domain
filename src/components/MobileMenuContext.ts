import { createContext } from 'react';

export type MobileMenuContextValue = {
  isOpen: boolean;
  open: () => void;
  close: () => void;
};

const MobileMenuContext = createContext<MobileMenuContextValue | null>(null);
export default MobileMenuContext;
