import React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '../../lib/cn';

export const Tabs = TabsPrimitive.Root;
export const TabsContent = TabsPrimitive.Content;

export function TabsList({
  className,
  ...props
}: TabsPrimitive.TabsListProps) {
  return (
    <TabsPrimitive.List
      className={cn(
        'inline-flex flex-wrap items-center gap-1 rounded-lg bg-[var(--ph-surface-subtle)] p-1 border border-[var(--ph-border)]',
        className
      )}
      {...props}
    />
  );
}

export function TabsTrigger({
  className,
  ...props
}: TabsPrimitive.TabsTriggerProps) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        'min-h-[36px] rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] data-[state=active]:bg-[var(--ph-surface)] data-[state=active]:text-[var(--ph-text)] data-[state=active]:shadow-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ph-primary)]',
        className
      )}
      {...props}
    />
  );
}
