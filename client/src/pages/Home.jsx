import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Sidebar } from '../components/common/Sidebar';
import { SettingsModal } from '../components/common/SettingsModal';
import { SystemStatusModal } from '../components/common/SystemStatusModal';
import { SearchBar } from '../components/home/SearchBar';
import { VideoGrid } from '../components/home/VideoGrid';
import { ControlBar } from '../components/home/ControlBar';
import { useVideos } from '../hooks/useVideos';
import { useSwipe } from '../hooks/useSwipe';
import { usePullToRefresh } from '../hooks/usePullToRefresh';

function Home() {
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isSystemStatusOpen, setIsSystemStatusOpen] = useState(false);

  const {
    loading,
    libraries,
    selectedLibraryId,
    setSelectedLibraryId,
    isDrawerOpen,
    setIsDrawerOpen,
    searchQuery,
    handleSearch,
    allUniqueTags,
    isFavoriteFilter,
    setIsFavoriteFilter,
    allFiltered,
    displayed,
    handleLoadMore,
    handleVideoClick,
    sortBy,
    sortOrder,
    isShuffled,
    handleSelectSortBy,
    toggleSortOrder,
    handleShuffle,
    handleRandomPlay,
    reloadVideos,
    scrollToTopBtnRef
  } = useVideos();

  // 右スワイプ時にサイドバー(Drawer)を開く処理を設定（モーダル表示中は無効化）
  const swipeHandlers = useSwipe({
    onSwipeRight: () => {
      if (!isSettingsOpen && !isSystemStatusOpen) setIsDrawerOpen(true);
    }
  });

  // 一番上で下へ引っ張った時にグリッドを再読み込み
  const { pullDistance, isThresholdReached } = usePullToRefresh({
    onRefresh: reloadVideos,
    disabled: loading || isDrawerOpen || isSettingsOpen || isSystemStatusOpen
  });

  return (
    <div 
      className="min-h-screen bg-zinc-900 text-zinc-200 flex flex-col relative pb-24"
      {...swipeHandlers}
    >
      {/* SideBar */}
      <Sidebar 
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        libraries={libraries}
        selectedLibraryId={selectedLibraryId}
        onSelectLibrary={setSelectedLibraryId}
      />

      {/* SettingsModal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />

      {/* SystemStatusModal */}
      <SystemStatusModal
        isOpen={isSystemStatusOpen}
        onClose={() => setIsSystemStatusOpen(false)}
        onReloadVideos={reloadVideos}
      />

      {/* SearchBar */}
      <SearchBar 
        onOpenMenu={() => setIsDrawerOpen(true)}
        onOpenSystemStatus={() => setIsSystemStatusOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        searchQuery={searchQuery}
        onSearch={handleSearch}
        tags={allUniqueTags}
        isFavoriteFilter={isFavoriteFilter}
        onToggleFavorite={() => setIsFavoriteFilter(!isFavoriteFilter)}
        resultCount={allFiltered.length}
      />

      {/* プルリフレッシュのインジケーター */}
      {pullDistance > 0 && (
        <div
          className="flex items-center justify-center gap-2 overflow-hidden text-zinc-400 text-xs select-none"
          style={{ height: `${pullDistance}px` }}
        >
          <RefreshCw
            size={18}
            className={isThresholdReached ? 'text-zinc-200' : 'text-zinc-500'}
            style={{ transform: `rotate(${pullDistance * 3}deg)` }}
          />
          <span className={isThresholdReached ? 'text-zinc-200 font-medium' : 'text-zinc-500'}>
            {isThresholdReached ? '離して再読み込み' : '引っ張って再読み込み'}
          </span>
        </div>
      )}

      {/* VideoGrid */}
      <VideoGrid 
        loading={loading}
        displayedVideos={displayed}
        allFilteredVideos={allFiltered}
        onLoadMore={handleLoadMore}
        onVideoClick={handleVideoClick}
      />
      
      {/* ControlBar */}
      <ControlBar 
        sortBy={sortBy}
        sortOrder={sortOrder}
        isShuffled={isShuffled}
        onSelectSortBy={handleSelectSortBy}
        onToggleSortOrder={toggleSortOrder}
        onShuffle={handleShuffle}
        onRandomPlay={handleRandomPlay}
        scrollToTopBtnRef={scrollToTopBtnRef}
        onScrollToTop={() => window.scrollTo({ top: 0, behavior: "smooth" })}
      />

    </div>
  );
}

export default Home;
