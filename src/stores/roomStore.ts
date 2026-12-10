'use client';

import { create } from 'zustand';
import type { GameMode, RoomPlayer } from '@/types';
import { createRoom, joinRoom, setPlayerReady, startRoom, getRoomPlayers } from '@/lib/supabase';
import { ACTIVE_ROOM_STORAGE_KEY } from '@/lib/constants';

interface RoomState {
  roomId: string | null;
  mode: GameMode | null;
  isHost: boolean;
  players: RoomPlayer[];
  roomStatus: 'waiting' | 'playing' | 'finished';

  createAndJoin: (mode: GameMode, playerId: string, nickname: string) => Promise<string>;
  joinExisting: (roomId: string, playerId: string, nickname: string) => Promise<void>;
  setReady: (roomId: string, playerId: string, ready?: boolean) => Promise<void>;
  startGame: (roomId: string, playerId: string) => Promise<void>;
  setPlayers: (players: RoomPlayer[]) => void;
  setRoomStatus: (status: 'waiting' | 'playing' | 'finished') => void;
  restoreHostRoom: (roomId: string, mode: GameMode, players: RoomPlayer[]) => void;
  reset: () => void;
}

export const useRoomStore = create<RoomState>((set) => ({
  roomId: null,
  mode: null,
  isHost: false,
  players: [],
  roomStatus: 'waiting',

  createAndJoin: async (mode, playerId, nickname) => {
    const room = await createRoom(mode, playerId);
    // 새로고침 복원을 위해 localStorage에 저장
    if (typeof window !== 'undefined') {
      localStorage.setItem(ACTIVE_ROOM_STORAGE_KEY, JSON.stringify({ roomId: room.id, mode: room.mode }));
    }
    set({
      roomId: room.id,
      mode: room.mode as GameMode,
      isHost: true,
      players: [{ playerId, nickname, ready: false }],
      roomStatus: 'waiting',
    });
    return room.id;
  },

  joinExisting: async (roomId, playerId, nickname) => {
    await joinRoom(roomId, playerId);
    // 참가 직후 실제 목록을 바로 조회 (본인만 있는 것처럼 보이는 플래시 방지)
    const players = await getRoomPlayers(roomId).catch(() => []);
    set({
      roomId,
      isHost: false,
      players: players.length > 0 ? players : [{ playerId, nickname, ready: false }],
      roomStatus: 'waiting',
    });
  },

  setReady: async (roomId, playerId, ready = true) => {
    await setPlayerReady(roomId, playerId, ready);
    set((state) => ({
      players: state.players.map((p) =>
        p.playerId === playerId ? { ...p, ready } : p
      ),
    }));
    // 닉네임 변경 직후 준비한 경우 등 — 최신 목록으로 즉시 갱신
    const players = await getRoomPlayers(roomId).catch(() => null);
    if (players && players.length > 0) set({ players });
  },

  startGame: async (roomId, playerId) => {
    await startRoom(roomId, playerId);
    if (typeof window !== 'undefined') {
      localStorage.removeItem(ACTIVE_ROOM_STORAGE_KEY);
    }
    set({ roomStatus: 'playing' });
  },

  setPlayers: (players) => set({ players }),

  setRoomStatus: (status) => set({ roomStatus: status }),

  restoreHostRoom: (roomId, mode, players) => {
    set({ roomId, mode, isHost: true, players, roomStatus: 'waiting' });
  },

  reset: () => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem(ACTIVE_ROOM_STORAGE_KEY);
    }
    set({ roomId: null, mode: null, isHost: false, players: [], roomStatus: 'waiting' });
  },
}));
