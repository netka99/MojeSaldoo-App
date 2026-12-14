import { api } from './api';

export interface UserPreferenceData {
  [key: string]: unknown;
}

async function getPreferences(): Promise<UserPreferenceData> {
  const res = await api.get<{ data: UserPreferenceData }>('/auth/me/preferences/');
  return res.data ?? {};
}

async function patchPreferences(patch: UserPreferenceData): Promise<UserPreferenceData> {
  const res = await api.patch<{ data: UserPreferenceData }>('/auth/me/preferences/', { data: patch });
  return res.data ?? {};
}

export const userPreferenceService = { getPreferences, patchPreferences };
