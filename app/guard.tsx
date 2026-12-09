import { useEffect } from 'react';
import { Platform } from 'react-native';
import { Redirect } from 'expo-router';

/**
 * The exit gate moved to the ExpressCart Staff app. Old bookmarks of /guard
 * land here (vercel.json also redirects /guard on the server).
 */
export default function MovedToStaffApp() {
  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.replace('/staff/gate');
  }, []);
  return Platform.OS === 'web' ? null : <Redirect href="/" />;
}
