import React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cn } from '../../lib/cn';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'primary', size = 'md', asChild = false, type = 'button', ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';

    const variantClasses: Record<NonNullable<ButtonProps['variant']>, string> = {
      primary:
        'bg-[var(--ph-primary)] text-[var(--ph-primary-fg)] hover:bg-[var(--ph-primary-hover)] border border-transparent',
      secondary:
        'bg-[var(--ph-surface-subtle)] text-[var(--ph-text)] hover:bg-[var(--ph-border)] border border-[var(--ph-border)]',
      outline:
        'bg-transparent text-[var(--ph-text)] hover:bg-[var(--ph-surface-subtle)] border border-[var(--ph-border-strong)]',
      ghost:
        'bg-transparent text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] hover:bg-[var(--ph-surface-subtle)] border border-transparent',
      danger:
        'bg-[var(--ph-danger)] text-white hover:opacity-90 border border-transparent',
    };

    const sizeClasses: Record<NonNullable<ButtonProps['size']>, string> = {
      sm: 'min-h-[36px] px-3 py-1.5 text-xs font-medium',
      md: 'min-h-[40px] px-4 py-2 text-sm font-medium',
      lg: 'min-h-[44px] px-5 py-2.5 text-sm font-semibold',
    };

    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : type}
        className={cn(
          'inline-flex items-center justify-center gap-2 rounded-[var(--ph-radius-control)] whitespace-nowrap shrink-0 transition-[background-color,border-color,color,transform,opacity] duration-[160ms] ph-ease active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ph-primary)] disabled:opacity-50 disabled:pointer-events-none cursor-pointer',
          variantClasses[variant],
          sizeClasses[size],
          className
        )}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';
