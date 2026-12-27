import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { getVideos, getLibraries } from '../api/jellyfin';
import { getFavorites, getWatchStats } from '../api/backend';
import { useLocalStorage } from './useLocalStorage';

const VALID_SORT_BY = new Set(['date', 'play_count', 'watch_time', 'last_watched']);

export function useVideos() {
  const navigate = useNavigate();
  const [videos, setVideos] = useState([]);
  const [libraries, setLibraries] = useState([]);
  const [loading, setLoading] = useState(true);

  // ローカルストレージと同期する状態
  const [searchQuery, setSearchQuery] = useLocalStorage('jellyfin_searchQuery', '');
  const [isFavoriteFilter, setIsFavoriteFilter] = useLocalStorage('jellyfin_isFavorite', false);
  const [selectedLibraryId, setSelectedLibraryId] = useLocalStorage('jellyfin_libraryId', null);
  const [rawSortBy, setSortBy] = useLocalStorage('jellyfin_sortBy', 'date');
  const sortBy = VALID_SORT_BY.has(rawSortBy) ? rawSortBy : 'date';
  const [sortOrder, setSortOrder] = useLocalStorage('jellyfin_sortOrder', 'desc');
  const [isShuffled, setIsShuffled] = useLocalStorage('jellyfin_isShuffled', false);
  const [shuffleSeed, setShuffleSeed] = useLocalStorage('jellyfin_shuffleSeed', 1);
  const [libraryHistory, setLibraryHistory] = useLocalStorage('jellyfin_libraryHistory', []);
  const [excludeTrashInAll] = useLocalStorage('jellyfin_excludeTrashInAll', false);

  // UIの状態
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  
  // 無限スクロール用の表示件数
  const [displayCount, setDisplayCount] = useState(() => {
    const saved = sessionStorage.getItem('jellyfin_displayCount');
    return saved ? parseInt(saved, 10) : 100;
  });

  const isFirstMountForFilter = useRef(true);
  const scrollToTopBtnRef = useRef(null);

  // ライブラリの履歴を更新する関数
  const handleSelectLibrary = useCallback((id) => {
    setSelectedLibraryId(id);
    sessionStorage.removeItem('jellyfin_hidden_ids'); // ライブラリ切り替え時に非表示リストをリセット
    if (id !== null) {
      setLibraryHistory(prev => {
        const history = Array.isArray(prev) ? prev : [];
        const newHistory = history.filter(item => item !== id);
        newHistory.unshift(id);
        return newHistory;
      });
    }
  }, [setSelectedLibraryId, setLibraryHistory]);

  // 履歴順にソートされたライブラリ
  const sortedLibraries = useMemo(() => {
    if (!libraries || libraries.length === 0) return [];
    
    return [...libraries].sort((a, b) => {
      const history = Array.isArray(libraryHistory) ? libraryHistory : [];
      const indexA = history.indexOf(a.Id);
      const indexB = history.indexOf(b.Id);
      
      if (indexA !== -1 && indexB !== -1) {
        return indexA - indexB;
      }
      if (indexA !== -1) return -1;
      if (indexB !== -1) return 1;
      
      return (a.Name || '').localeCompare(b.Name || '');
    });
  }, [libraries, libraryHistory]);

  // 1. 初回マウント時にライブラリ一覧を取得
  useEffect(() => {
    const fetchLibs = async () => {
      try {
        const data = await getLibraries();
        setLibraries(data.Items || []);
      } catch (error) {
        console.error(error);
      }
    };
    fetchLibs();
  }, []);

  // 2. 選択されたライブラリが変わるたびに動画・お気に入り・視聴統計を取得
  const loadVideosData = useCallback(async (libraryId) => {
    const [data, favoriteList, watchStatsMap] = await Promise.all([
      getVideos(libraryId),
      getFavorites().catch((err) => {
        console.error('Failed to fetch favorites:', err);
        return [];
      }),
      getWatchStats().catch((err) => {
        console.error('Failed to fetch watch stats:', err);
        return {};
      }),
    ]);

    const favoriteSet = new Set(favoriteList);
    return (data.Items || []).map((video) => {
      const fileName = video.Path ? video.Path.split(/[\\/]/).pop() : '';
      const isFav = fileName ? favoriteSet.has(fileName) : false;
      const stat = fileName ? watchStatsMap[fileName] : null;
      return {
        ...video,
        FileName: fileName,
        UserData: {
          ...video.UserData,
          IsFavorite: isFav,
        },
        WatchStats: {
          playCount: stat?.play_count ?? 0,
          totalWatchSeconds: stat?.total_watch_seconds ?? 0,
          lastWatchedAt: stat?.last_watched_at ?? null,
        },
      };
    });
  }, []);

  useEffect(() => {
    const fetchVideos = async () => {
      setLoading(true);
      
      // プレイヤーから移動・削除・復元して戻ってきた直後の場合、JellyfinのDB更新を待つため少し遅延させる
      if (sessionStorage.getItem('jellyfin_delay_fetch')) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        sessionStorage.removeItem('jellyfin_delay_fetch');
      }

      try {
        const items = await loadVideosData(selectedLibraryId);
        setVideos(items);
      } catch (error) {
        console.error(error);
      }
      setLoading(false);
    };
    fetchVideos();
  }, [selectedLibraryId, loadVideosData]);

  // グリッドの手動再読み込み
  const reloadVideos = useCallback(async () => {
    setLoading(true);
    sessionStorage.removeItem('jellyfin_hidden_ids');
    try {
      const [items, libData] = await Promise.all([
        loadVideosData(selectedLibraryId),
        getLibraries().catch((err) => {
          console.error(err);
          return null;
        }),
      ]);
      setVideos(items);
      if (libData?.Items) {
        setLibraries(libData.Items);
      }
    } catch (error) {
      console.error(error);
    }
    setLoading(false);
  }, [selectedLibraryId, loadVideosData]);

  // 3. フィルターやライブラリが変わった時のリセット処理
  useEffect(() => {
    if (isFirstMountForFilter.current) {
      isFirstMountForFilter.current = false;
      return;
    }
    setDisplayCount(100);
    sessionStorage.setItem('jellyfin_displayCount', '100');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [isFavoriteFilter, selectedLibraryId]);

  // 4. スクロール位置の復元
  useEffect(() => {
    if (!loading) {
      const saved = sessionStorage.getItem('jellyfin_scrollPosition');
      if (saved) {
        // VirtuosoGridがアイテムサイズを測定し、全体の高さをDOMに展開するまでには
        // スマホ等の環境だと数フレーム（数十ミリ秒）かかるため、少し待ってからスクロールする
        setTimeout(() => {
          window.scrollTo({ top: parseInt(saved, 10), behavior: 'instant' });
        }, 100);
        sessionStorage.removeItem('jellyfin_scrollPosition');
      }
    }
  }, [loading]);

  // 5. スクロール検知（上に戻るボタンの制御：300pxより下かつ上スクロール時のみ表示）
  useEffect(() => {
    let lastScrollY = window.scrollY;
    let isScrollingUp = false;
    let ticking = false;

    const updateScrollTopBtn = (show) => {
      if (!scrollToTopBtnRef.current) return;
      if (show) {
        scrollToTopBtnRef.current.style.opacity = "1";
        scrollToTopBtnRef.current.style.pointerEvents = "auto";
        scrollToTopBtnRef.current.style.transform = "translateY(0)";
      } else {
        scrollToTopBtnRef.current.style.opacity = "0";
        scrollToTopBtnRef.current.style.pointerEvents = "none";
        scrollToTopBtnRef.current.style.transform = "translateY(10px)";
      }
    };

    const handleScroll = () => {
      if (!ticking) {
        window.requestAnimationFrame(() => {
          const currentScrollY = window.scrollY;

          if (currentScrollY < lastScrollY) {
            isScrollingUp = true;
          } else if (currentScrollY > lastScrollY) {
            isScrollingUp = false;
          }

          updateScrollTopBtn(currentScrollY > 300 && isScrollingUp);

          lastScrollY = currentScrollY;
          ticking = false;
        });
        ticking = true;
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    
    return () => {
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  // --- 計算ロジック ---

  const isTrashVideo = useCallback((video) => {
    return typeof video?.Path === 'string' && /[\\/]trash[\\/]/i.test(video.Path);
  }, []);

  // サジェスト用タグリスト生成
  const allUniqueTags = useMemo(() => {
    if (!videos || videos.length === 0) return [];
    const tagSet = new Set();
    videos.forEach(video => {
      if (selectedLibraryId === null && excludeTrashInAll && isTrashVideo(video)) {
        return;
      }
      if (video.Tags && video.Tags.length > 0) {
        video.Tags.forEach(tag => tagSet.add(tag.replace(/ /g, '_')));
      }
    });
    return Array.from(tagSet).sort((a, b) => a.localeCompare(b));
  }, [videos, selectedLibraryId, excludeTrashInAll, isTrashVideo]);

  // フィルタリングとソートの適用
  const { allFiltered, displayed } = useMemo(() => {
    if (!videos) return { allFiltered: [], displayed: [] };
    
    let filtered = [...videos];

    // 「すべての動画」表示時にゴミ箱（trash/）を除外する設定がONの場合
    if (selectedLibraryId === null && excludeTrashInAll) {
      filtered = filtered.filter(video => !isTrashVideo(video));
    }

    // 直近で移動・論理削除・復元した動画を一時的に非表示にする（15秒間）
    const hiddenMap = JSON.parse(sessionStorage.getItem('jellyfin_hidden_ids') || '{}');
    const now = Date.now();
    filtered = filtered.filter(video => {
      const hiddenTime = hiddenMap[video.Id];
      // 15000ミリ秒（15秒）以内なら非表示
      if (hiddenTime && now - hiddenTime < 15000) return false;
      return true;
    });
    
    if (isFavoriteFilter) {
      filtered = filtered.filter(video => video.UserData?.IsFavorite);
    }

    if (searchQuery.trim()) {
      const keywords = searchQuery.toLowerCase().split(/\s+/).filter(Boolean);
      filtered = filtered.filter(video => {
        const tags = video.Tags || [];
        return keywords.every(keyword => {
          const normalizedKeyword = keyword.replace(/_/g, ' ');
          return tags.some(tag => tag.toLowerCase() === normalizedKeyword);
        });
      });
    }

    if (isShuffled) {
      filtered.sort((a, b) => String(a.Id).localeCompare(String(b.Id)));
      let a = (shuffleSeed || 1) >>> 0;
      const nextRandom = () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      for (let i = filtered.length - 1; i > 0; i--) {
        const j = Math.floor(nextRandom() * (i + 1));
        [filtered[i], filtered[j]] = [filtered[j], filtered[i]];
      }
    } else {
      const compareDateDesc = (a, b) => {
        const dateA = new Date(a.DateCreated || 0).getTime();
        const dateB = new Date(b.DateCreated || 0).getTime();
        return dateB - dateA;
      };

      filtered.sort((a, b) => {
        if (sortBy === 'play_count') {
          const countA = a.WatchStats?.playCount || 0;
          const countB = b.WatchStats?.playCount || 0;
          if (countA !== countB) {
            return sortOrder === 'asc' ? countA - countB : countB - countA;
          }
          const secA = a.WatchStats?.totalWatchSeconds || 0;
          const secB = b.WatchStats?.totalWatchSeconds || 0;
          if (secA !== secB) {
            return sortOrder === 'asc' ? secA - secB : secB - secA;
          }
          return compareDateDesc(a, b);
        }

        if (sortBy === 'watch_time') {
          const secA = a.WatchStats?.totalWatchSeconds || 0;
          const secB = b.WatchStats?.totalWatchSeconds || 0;
          if (secA !== secB) {
            return sortOrder === 'asc' ? secA - secB : secB - secA;
          }
          const countA = a.WatchStats?.playCount || 0;
          const countB = b.WatchStats?.playCount || 0;
          if (countA !== countB) {
            return sortOrder === 'asc' ? countA - countB : countB - countA;
          }
          return compareDateDesc(a, b);
        }

        if (sortBy === 'last_watched') {
          const tsA = a.WatchStats?.lastWatchedAt ? new Date(a.WatchStats.lastWatchedAt).getTime() : null;
          const tsB = b.WatchStats?.lastWatchedAt ? new Date(b.WatchStats.lastWatchedAt).getTime() : null;
          if (tsA === null && tsB === null) {
            return compareDateDesc(a, b);
          }
          if (tsA === null) {
            // desc(最近見た順): 未視聴は末尾 / asc(見ていない順): 未視聴は先頭
            return sortOrder === 'asc' ? -1 : 1;
          }
          if (tsB === null) {
            return sortOrder === 'asc' ? 1 : -1;
          }
          if (tsA !== tsB) {
            return sortOrder === 'asc' ? tsA - tsB : tsB - tsA;
          }
          return compareDateDesc(a, b);
        }

        // デフォルト: 追加日時 (date)
        const dateA = new Date(a.DateCreated || 0).getTime();
        const dateB = new Date(b.DateCreated || 0).getTime();
        return sortOrder === 'asc' ? dateA - dateB : dateB - dateA;
      });
    }

    return {
      allFiltered: filtered,
      displayed: filtered.slice(0, displayCount)
    };
  }, [videos, selectedLibraryId, excludeTrashInAll, isTrashVideo, sortBy, sortOrder, isShuffled, shuffleSeed, isFavoriteFilter, displayCount, searchQuery]);

  // --- イベントハンドラ ---

  const handleSearch = useCallback((newQuery) => {
    setSearchQuery(newQuery);
    setDisplayCount(100);
    sessionStorage.setItem('jellyfin_displayCount', '100');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [setSearchQuery]);

  const handleSelectSortBy = useCallback((nextSortBy) => {
    if (!VALID_SORT_BY.has(nextSortBy)) return;
    if (sortBy !== nextSortBy) {
      setSortBy(nextSortBy);
      setSortOrder('desc');
      setIsShuffled(false);
    } else if (isShuffled) {
      setIsShuffled(false);
    } else {
      setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    }
    setDisplayCount(100);
    sessionStorage.setItem('jellyfin_displayCount', '100');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [sortBy, isShuffled, setSortBy, setSortOrder, setIsShuffled]);

  const toggleSortOrder = useCallback(() => {
    if (isShuffled) {
      setIsShuffled(false);
    } else {
      setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    }
    setDisplayCount(100);
    sessionStorage.setItem('jellyfin_displayCount', '100');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [isShuffled, setIsShuffled, setSortOrder]);

  const handleShuffle = useCallback(() => {
    setIsShuffled(true);
    setShuffleSeed((prev) => ((prev + Math.floor(Math.random() * 0x7fffffff) + 1) >>> 0) || 1);
    setDisplayCount(100);
    sessionStorage.setItem('jellyfin_displayCount', '100');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [setIsShuffled, setShuffleSeed]);

  const handleLoadMore = useCallback(() => {
    setDisplayCount((prev) => {
      // すべて表示済みの場合は増やさない
      if (allFiltered && prev >= allFiltered.length) return prev;
      
      const newCount = prev + 100;
      sessionStorage.setItem('jellyfin_displayCount', newCount.toString());
      return newCount;
    });
  }, [allFiltered]);

  const handleVideoClick = useCallback(() => {
    const currentScrollY = window.scrollY;
    sessionStorage.setItem('jellyfin_scrollPosition', currentScrollY.toString());
    sessionStorage.setItem('jellyfin_displayCount', displayCount.toString());
  }, [displayCount]);

  const handleRandomPlay = useCallback(() => {
    if (!allFiltered || allFiltered.length === 0) return;

    const shuffleArray = (array) => {
      const newArray = [...array];
      for (let i = newArray.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [newArray[i], newArray[j]] = [newArray[j], newArray[i]];
      }
      return newArray;
    };
    
    // History APIのサイズ制限対策として、Idとファイル名・お気に入り情報だけを残した軽量オブジェクトに変換
    const lightweightPlaylist = allFiltered.map(v => ({
      Id: v.Id,
      FileName: v.FileName || '',
      ImageTags: v.ImageTags?.Primary ? { Primary: v.ImageTags.Primary } : undefined,
      UserData: { IsFavorite: v.UserData?.IsFavorite || false }
    }));
    
    const shuffledPlaylist = shuffleArray(lightweightPlaylist);
    const randomVideo = shuffledPlaylist[0];
    
    navigate(`/player/${randomVideo.Id}`, { state: { playlist: shuffledPlaylist } });
  }, [allFiltered, navigate]);


  // Componentで必要なStateや関数を全て返す
  return {
    loading,
    libraries: sortedLibraries,
    selectedLibraryId,
    setSelectedLibraryId: handleSelectLibrary,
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
  };
}
