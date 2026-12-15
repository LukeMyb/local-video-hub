import { useState, useRef, useEffect } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Shuffle,
  Play,
  ArrowUp,
  ChevronUp,
  Check,
  Calendar,
  Eye,
  Clock,
  History,
} from 'lucide-react';

const SORT_OPTIONS = [
  {
    value: 'date',
    label: '追加日',
    pillLabel: { desc: '新しい順', asc: '古い順' },
    orderLabel: { desc: '新しい順', asc: '古い順' },
    Icon: Calendar,
  },
  {
    value: 'play_count',
    label: '視聴回数',
    pillLabel: { desc: '視聴回数', asc: '視聴回数' },
    orderLabel: { desc: '多い順', asc: '少ない順' },
    Icon: Eye,
  },
  {
    value: 'watch_time',
    label: '視聴時間',
    pillLabel: { desc: '視聴時間', asc: '視聴時間' },
    orderLabel: { desc: '長い順', asc: '短い順' },
    Icon: Clock,
  },
  {
    value: 'last_watched',
    label: '最終視聴',
    pillLabel: { desc: '最近見た', asc: '未視聴順' },
    orderLabel: { desc: '最近見た順', asc: '見ていない順' },
    Icon: History,
  },
];

export function ControlBar({
  sortBy = 'date',
  sortOrder = 'desc',
  isShuffled = false,
  onSelectSortBy,
  onToggleSortOrder,
  onShuffle,
  onRandomPlay,
  scrollToTopBtnRef,
  onScrollToTop,
}) {
  const [isSortMenuOpen, setIsSortMenuOpen] = useState(false);
  const barRef = useRef(null);

  const currentOption =
    SORT_OPTIONS.find((opt) => opt.value === sortBy) || SORT_OPTIONS[0];
  const currentDirectionLabel =
    currentOption.orderLabel[sortOrder] || currentOption.orderLabel.desc;
  const currentPillLabel =
    currentOption.pillLabel[sortOrder] || currentOption.pillLabel.desc;

  useEffect(() => {
    if (!isSortMenuOpen) return;

    const handleClickOutside = (event) => {
      if (barRef.current && !barRef.current.contains(event.target)) {
        setIsSortMenuOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsSortMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isSortMenuOpen]);

  const handleSortOptionClick = (value) => {
    setIsSortMenuOpen(false);
    if (onSelectSortBy) {
      onSelectSortBy(value);
    }
  };

  const handleDirectionClick = () => {
    setIsSortMenuOpen(false);
    if (onToggleSortOrder) {
      onToggleSortOrder();
    }
  };

  const handleShuffleClick = () => {
    setIsSortMenuOpen(false);
    if (onShuffle) {
      onShuffle();
    }
  };

  const handleRandomPlayClick = () => {
    setIsSortMenuOpen(false);
    if (onRandomPlay) {
      onRandomPlay();
    }
  };

  return (
    <>
      {/* ピル型のフローティングコントロールバー */}
      <div
        ref={barRef}
        className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 w-max max-w-[95vw]"
      >
        {/* 上向きソート項目ポップアップメニュー（overflow-x-autoの外に配置してクリップを防ぐ） */}
        {isSortMenuOpen && (
          <div
            role="menu"
            aria-label="並び替え基準"
            className="absolute bottom-full left-0 mb-2.5 w-60 max-w-[90vw] bg-zinc-900/95 backdrop-blur-md border border-zinc-700/80 rounded-2xl shadow-2xl py-1.5 z-50 overflow-hidden"
          >
            {SORT_OPTIONS.map((option) => {
              const IconComponent = option.Icon;
              const isSelected = option.value === currentOption.value;
              const isActive = isSelected && !isShuffled;
              const subLabel = isSelected
                ? option.orderLabel[sortOrder]
                : option.orderLabel.desc;

              return (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isActive}
                  onClick={() => handleSortOptionClick(option.value)}
                  className={`w-full px-3.5 py-2.5 text-sm transition-colors flex items-center justify-between gap-2 text-left ${
                    isActive
                      ? 'bg-zinc-800/90 text-white font-medium'
                      : 'text-zinc-300 hover:text-white hover:bg-zinc-800/60'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <IconComponent
                      size={16}
                      className={isActive ? 'text-blue-400 shrink-0' : 'text-zinc-400 shrink-0'}
                    />
                    <span className="truncate">{option.label}</span>
                  </span>

                  <span className="flex items-center gap-1.5 shrink-0">
                    <span className={`text-xs ${isActive ? 'text-zinc-300' : 'text-zinc-500'}`}>
                      {subLabel}
                    </span>
                    <span className="w-4 flex items-center justify-center">
                      {isActive && <Check size={15} className="text-blue-400" />}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="bg-zinc-800/90 backdrop-blur-md border border-zinc-700 shadow-2xl rounded-full px-1.5 py-1.5 flex flex-row items-center gap-0.5 sm:gap-1 overflow-x-auto scrollbar-hide">
          {/* スプリット型ソートボタン（左: 昇降反転1タップ / 右: 項目選択メニュー） */}
          <div
            className={`flex flex-row items-center rounded-full transition-colors shrink-0 ${
              !isShuffled
                ? 'bg-zinc-700/80 text-white'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <button
              type="button"
              onClick={handleDirectionClick}
              className="flex items-center justify-center pl-2.5 pr-1.5 sm:pl-3 sm:pr-2 py-2 rounded-l-full hover:bg-zinc-600/70 transition-colors"
              title={
                isShuffled
                  ? `シャッフルを解除して「${currentOption.label}（${currentDirectionLabel}）」に戻す`
                  : `並び順を反転（現在: ${currentOption.label}・${currentDirectionLabel}）`
              }
              aria-label="並び順を反転"
            >
              {sortOrder === 'desc' ? (
                <ArrowDownWideNarrow size={17} />
              ) : (
                <ArrowUpNarrowWide size={17} />
              )}
            </button>

            <div className="w-px h-4 bg-zinc-600/70 shrink-0" />

            <button
              type="button"
              onClick={() => setIsSortMenuOpen((prev) => !prev)}
              aria-expanded={isSortMenuOpen}
              aria-haspopup="menu"
              className="flex flex-row items-center gap-1 pl-1.5 pr-2 sm:pl-2 sm:pr-3 py-2 rounded-r-full hover:bg-zinc-600/70 transition-colors"
              title={`並び替え項目を変更（現在: ${currentOption.label}・${currentDirectionLabel}）`}
            >
              <span className="text-sm font-medium whitespace-nowrap">
                {currentPillLabel}
              </span>
              <ChevronUp
                size={14}
                className={`transition-transform duration-200 shrink-0 ${
                  isSortMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>

          <div className="w-px h-5 bg-zinc-700 sm:mx-0.5 shrink-0" />

          {/* シャッフルソートボタン */}
          <button
            type="button"
            onClick={handleShuffleClick}
            className={`flex flex-row items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-2 rounded-full transition-colors shrink-0 ${
              isShuffled
                ? 'bg-zinc-700/80 text-white'
                : 'text-zinc-300 hover:bg-zinc-700'
            }`}
            title="表示順をシャッフル"
          >
            <Shuffle size={17} />
            <span className="text-sm font-medium whitespace-nowrap">シャッフル</span>
          </button>

          <div className="w-px h-5 bg-zinc-700 sm:mx-0.5 shrink-0" />

          {/* ランダム再生ボタン */}
          <button
            type="button"
            onClick={handleRandomPlayClick}
            className="flex flex-row items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-2 rounded-full hover:bg-zinc-700 transition-colors text-blue-400 shrink-0"
            title="現在の絞り込み結果をランダムに再生"
          >
            <Play size={16} className="fill-current" />
            <span className="text-sm font-medium whitespace-nowrap">ランダム再生</span>
          </button>
        </div>
      </div>

      {/* 一番上に戻るボタン */}
      <button
        ref={scrollToTopBtnRef}
        onClick={onScrollToTop}
        className="fixed bottom-6 right-6 p-3 bg-zinc-800/50 text-white rounded-full shadow-lg backdrop-blur-md transition-all duration-300 hover:bg-zinc-700/80 z-40 opacity-0 pointer-events-none translate-y-2 border border-zinc-700/50"
      >
        <ArrowUp size={24} />
      </button>
    </>
  );
}
