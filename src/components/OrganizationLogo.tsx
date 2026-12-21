'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';

type OrganizationLogoProps = {
  darkPath: string;
  lightPath: string;
  alt: string;
  width: number;
  height: number;
  className: string;
};

export default function OrganizationLogo({
  darkPath,
  lightPath,
  alt,
  width,
  height,
  className,
}: OrganizationLogoProps) {
  const [isDark, setIsDark] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    const syncTheme = () => setIsDark(root.classList.contains('dark'));
    syncTheme();

    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  return (
    <Image
      src={isDark ? darkPath : lightPath}
      alt={alt}
      width={width}
      height={height}
      className={className}
      priority
    />
  );
}
