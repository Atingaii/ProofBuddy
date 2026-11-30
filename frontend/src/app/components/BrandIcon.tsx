import React from 'react';

export function BrandIcon({ size, className }: { size: number; className?: string }) {
  return <img src="/proofbuddy-icon-64.png" alt="" width={size} height={size} className={className} />;
}
