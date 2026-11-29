import React from 'react';
import type { VisibilityScope } from '../api';

interface VisibilityPickerProps {
    value: VisibilityScope;
    onChange: (next: VisibilityScope) => void;
    allowFamily?: boolean;
    label?: string;
}

const OPTIONS: Array<{ value: VisibilityScope; label: string; hint: string }> = [
    { value: 'family', label: 'Семейная', hint: 'Видна семье по правам ролей' },
    { value: 'personal', label: 'Личная', hint: 'По вашим настройкам приватности' },
    { value: 'private', label: 'Только я', hint: 'Скрыта от всех участников' },
];

export const VisibilityPicker: React.FC<VisibilityPickerProps> = ({
    value,
    onChange,
    allowFamily = true,
    label = 'Видимость для семьи',
}) => {
    return (
        <div className="space-y-2">
            <label className="text-sm font-medium text-slate-700 dark:text-[var(--color-text-muted)]">
                {label}
            </label>
            <div className="grid grid-cols-3 gap-2">
                {OPTIONS.map(opt => {
                    const disabled = opt.value === 'family' && !allowFamily;
                    const active = value === opt.value;
                    return (
                        <button
                            key={opt.value}
                            type="button"
                            disabled={disabled}
                            onClick={() => onChange(opt.value)}
                            title={disabled ? 'Недостаточно прав для добавления в общий бюджет' : opt.hint}
                            className={`rounded-xl border px-2.5 py-2 text-xs font-bold transition-all text-center ${
                                active
                                    ? opt.value === 'family'
                                        ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                        : opt.value === 'personal'
                                            ? 'border-violet-500 bg-violet-500/15 text-violet-700 dark:text-violet-300'
                                            : 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    : 'border-[var(--color-border-default)] bg-[var(--color-surface-soft)] text-slate-600 dark:text-[var(--color-text-muted)] hover:border-slate-300'
                            } ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
                        >
                            {opt.label}
                        </button>
                    );
                })}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-[var(--color-text-muted)]">
                {!allowFamily && value !== 'family'
                    ? 'Добавление в общий бюджет ограничено ролью — запись будет сохранена как личная.'
                    : OPTIONS.find(o => o.value === value)?.hint}
            </p>
        </div>
    );
};

export const VisibilityBadge: React.FC<{ visibility?: VisibilityScope }> = ({ visibility }) => {
    if (!visibility || visibility === 'family') return null;
    if (visibility === 'private') {
        return (
            <span className="inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                Только я
            </span>
        );
    }
    return (
        <span className="inline-flex items-center rounded-full border border-violet-500/35 bg-violet-500/12 px-2 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300">
            Личная
        </span>
    );
};

export const AuthorBadge: React.FC<{ authorName?: string | null }> = ({ authorName }) => {
    if (!authorName) return null;
    return (
        <span className="inline-flex items-center rounded-full border border-[var(--color-border-default)] bg-[var(--color-surface-soft)] px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-[var(--color-text-muted)]">
            {authorName}
        </span>
    );
};
