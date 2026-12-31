import React from 'react';
import { cn } from '../../lib/cn';

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      'w-full min-h-[40px] rounded-lg border border-[var(--ph-border-strong)] bg-[var(--ph-surface)] px-3 py-2 text-base md:text-sm text-[var(--ph-text)] placeholder:text-[var(--ph-text-subtle)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ph-primary)] disabled:opacity-50',
      className
    )}
    {...props}
  />
));
Input.displayName = 'Input';

export const SelectField = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, ...props }, ref) => (
  <select
    ref={ref}
    className={cn(
      'w-full min-h-[40px] rounded-lg border border-[var(--ph-border-strong)] bg-[var(--ph-surface)] px-3 py-2 text-base md:text-sm text-[var(--ph-text)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ph-primary)] disabled:opacity-50',
      className
    )}
    {...props}
  />
));
SelectField.displayName = 'SelectField';

export const TextArea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'w-full rounded-lg border border-[var(--ph-border-strong)] bg-[var(--ph-surface)] px-3 py-2 text-base md:text-sm text-[var(--ph-text)] placeholder:text-[var(--ph-text-subtle)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ph-primary)] disabled:opacity-50',
      className
    )}
    {...props}
  />
));
TextArea.displayName = 'TextArea';
