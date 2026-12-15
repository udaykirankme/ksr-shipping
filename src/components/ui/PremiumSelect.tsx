"use client";

import { useState, useRef, useEffect, useId, useCallback } from "react";
import { ChevronDown, Check } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";

interface Option {
  value: string;
  label: string;
  disabled?: boolean;
}

interface PremiumSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
  buttonClassName?: string;
  menuClassName?: string;
}

export function PremiumSelect({ value, onChange, options, placeholder = "Select an option", required, disabled, compact, className, buttonClassName, menuClassName }: PremiumSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const shouldScrollRef = useRef(false);
  const typeaheadBufferRef = useRef("");
  const typeaheadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;

  const findBoundaryEnabledIndex = useCallback(
    (direction: "first" | "last"): number => {
      if (options.length === 0) return -1;
      if (direction === "first") {
        return options.findIndex((opt) => !opt.disabled);
      }
      for (let i = options.length - 1; i >= 0; i--) {
        if (!options[i].disabled) return i;
      }
      return -1;
    },
    [options]
  );

  const findInitialHighlightedIndex = useCallback(
    (fallbackDirection: "first" | "last" = "first"): number => {
      const selectedIdx = options.findIndex((opt) => opt.value === value && !opt.disabled);
      if (selectedIdx >= 0) return selectedIdx;
      return findBoundaryEnabledIndex(fallbackDirection);
    },
    [options, value, findBoundaryEnabledIndex]
  );

  const findNextEnabledIndex = useCallback(
    (currentIdx: number, step: 1 | -1): number => {
      const len = options.length;
      if (len === 0) return -1;
      const start = currentIdx < 0 || currentIdx >= len ? (step === 1 ? -1 : 0) : currentIdx;
      for (let offset = 1; offset <= len; offset++) {
        const candidate = (start + step * offset + len) % len;
        if (!options[candidate]?.disabled) {
          return candidate;
        }
      }
      return -1;
    },
    [options]
  );

  // Close on click outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    return () => {
      if (typeaheadTimerRef.current) {
        clearTimeout(typeaheadTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen || highlightedIndex < 0 || !shouldScrollRef.current) return;
    shouldScrollRef.current = false;
    const rafId = requestAnimationFrame(() => {
      optionRefs.current[highlightedIndex]?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(rafId);
  }, [isOpen, highlightedIndex]);

  const openDropdownAt = (initialIndex: number) => {
    if (disabled) return;
    shouldScrollRef.current = true;
    setHighlightedIndex(initialIndex);
    setIsOpen(true);
  };

  const selectOptionAt = (idx: number) => {
    const opt = options[idx];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    setIsOpen(false);
    buttonRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) {
        openDropdownAt(findInitialHighlightedIndex("first"));
      } else {
        shouldScrollRef.current = true;
        setHighlightedIndex((prev) => findNextEnabledIndex(prev, 1));
      }
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!isOpen) {
        openDropdownAt(findInitialHighlightedIndex("last"));
      } else {
        shouldScrollRef.current = true;
        setHighlightedIndex((prev) => findNextEnabledIndex(prev, -1));
      }
      return;
    }

    if (e.key === "Home") {
      if (isOpen) {
        e.preventDefault();
        shouldScrollRef.current = true;
        setHighlightedIndex(findBoundaryEnabledIndex("first"));
      }
      return;
    }

    if (e.key === "End") {
      if (isOpen) {
        e.preventDefault();
        shouldScrollRef.current = true;
        setHighlightedIndex(findBoundaryEnabledIndex("last"));
      }
      return;
    }

    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!isOpen) {
        openDropdownAt(findInitialHighlightedIndex("first"));
      } else if (highlightedIndex >= 0 && !options[highlightedIndex]?.disabled) {
        selectOptionAt(highlightedIndex);
      } else {
        setIsOpen(false);
      }
      return;
    }

    if (e.key === "Escape") {
      if (isOpen) {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
        buttonRef.current?.focus();
      }
      return;
    }

    if (e.key === "Tab") {
      if (isOpen) {
        setIsOpen(false);
      }
      return;
    }

    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const char = e.key.toLowerCase();
      if (typeaheadTimerRef.current) {
        clearTimeout(typeaheadTimerRef.current);
      }
      typeaheadBufferRef.current += char;
      typeaheadTimerRef.current = setTimeout(() => {
        typeaheadBufferRef.current = "";
      }, 600);

      const query = typeaheadBufferRef.current;
      const startIdx = isOpen && highlightedIndex >= 0 ? highlightedIndex : -1;
      let matchIdx = -1;
      for (let offset = 1; offset <= options.length; offset++) {
        const idx = (startIdx + offset) % options.length;
        const opt = options[idx];
        if (!opt.disabled && opt.label.trim().toLowerCase().startsWith(query)) {
          matchIdx = idx;
          break;
        }
      }
      if (matchIdx === -1 && query.length > 1) {
        typeaheadBufferRef.current = char;
        for (let offset = 1; offset <= options.length; offset++) {
          const idx = (startIdx + offset) % options.length;
          const opt = options[idx];
          if (!opt.disabled && opt.label.trim().toLowerCase().startsWith(char)) {
            matchIdx = idx;
            break;
          }
        }
      }

      if (matchIdx >= 0) {
        e.preventDefault();
        shouldScrollRef.current = true;
        setHighlightedIndex(matchIdx);
        if (!isOpen) {
          setIsOpen(true);
        }
      }
    }
  };

  const selectedOption = options.find((opt) => opt.value === value);

  return (
    <div className={cn("relative w-full", className)} ref={dropdownRef} onKeyDown={handleKeyDown}>
      {/* Hidden native select for form submission/validation if needed */}
      <select 
         value={value} 
         onChange={(e) => onChange(e.target.value)} 
         required={required} 
         disabled={disabled}
         tabIndex={-1}
         aria-hidden="true"
         className="hidden"
      >
         <option value="" disabled>{placeholder}</option>
         {options.map(opt => <option key={opt.value} value={opt.value} disabled={opt.disabled}>{opt.label}</option>)}
      </select>

      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        aria-required={required}
        aria-activedescendant={
          isOpen && highlightedIndex >= 0 ? `${baseId}-opt-${highlightedIndex}` : undefined
        }
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          if (isOpen) {
            setIsOpen(false);
          } else {
            openDropdownAt(findInitialHighlightedIndex("first"));
          }
        }}
        className={cn(
          "w-full rounded-xl border flex items-center justify-between transition-all duration-300 outline-none text-left focus-visible:border-orange-500 focus-visible:ring-4 focus-visible:ring-orange-500/20",
          compact ? "h-11 px-3 py-2 text-sm gap-1" : "px-5 py-4",
          disabled ? "bg-gray-50/50 border-gray-200 text-gray-500 cursor-not-allowed opacity-75" :
          isOpen 
            ? "bg-white border-orange-500 ring-4 ring-orange-500/20 shadow-[0_0_20px_rgba(249,115,22,0.15)]" 
            : "bg-gray-50/50 border-gray-200 hover:bg-white hover:border-orange-300 hover:shadow-[0_0_15px_rgba(249,115,22,0.1)]",
          buttonClassName
        )}
      >
        <span className={cn("font-medium truncate", compact ? "pr-0.5" : "pr-4", !selectedOption ? "text-gray-400 font-normal" : "text-gray-900")}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown className={cn(compact ? "w-4 h-4" : "w-5 h-5", "text-gray-400 transition-transform duration-300 shrink-0", isOpen && "rotate-180 text-orange-500")} />
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            id={listboxId}
            role="listbox"
            tabIndex={-1}
            initial={{ opacity: 0, y: -10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.95 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className={cn(
              "absolute z-50 w-full mt-2 bg-white/95 backdrop-blur-xl rounded-2xl shadow-[0_10px_40px_-10px_rgba(0,0,0,0.15)] border border-gray-100/80 overflow-hidden p-2",
              menuClassName
            )}
          >
            <div className="max-h-60 overflow-y-auto custom-scrollbar flex flex-col gap-1 pr-1">
              {options.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlightedIndex;
                return (
                  <button
                    key={opt.value}
                    id={`${baseId}-opt-${idx}`}
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={opt.disabled}
                    disabled={opt.disabled}
                    tabIndex={-1}
                    onMouseEnter={() => {
                      if (!opt.disabled) {
                        setHighlightedIndex(idx);
                      }
                    }}
                    onClick={() => selectOptionAt(idx)}
                    className={cn(
                      "w-full text-left px-4 py-3 rounded-xl flex items-center justify-between transition-all duration-200 text-sm font-medium",
                      opt.disabled
                        ? "text-gray-300 cursor-not-allowed"
                        : isSelected && isHighlighted
                          ? "bg-orange-100/90 text-orange-700"
                          : isSelected
                            ? "bg-orange-50 text-orange-600"
                            : isHighlighted
                              ? "bg-orange-50/80 text-orange-600"
                              : "text-gray-700 hover:bg-orange-50/50 hover:text-orange-600"
                    )}
                  >
                    {opt.label}
                    {isSelected && <Check className="w-4 h-4 text-orange-500 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
