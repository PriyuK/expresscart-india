import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Compass } from 'lucide-react-native';
import { SPACE } from '../theme/ec';
import { Button, Text, useTheme } from '../components/ui';

/** Shown for any address the app doesn't know. */
export default function NotFoundScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: c.bg,
        justifyContent: 'center',
        paddingHorizontal: SPACE.lg,
        paddingTop: insets.top,
        paddingBottom: insets.bottom + SPACE.xl,
      }}
    >
      <View style={{ alignItems: 'center' }}>
        <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}>
          <Compass size={28} color={c.textMuted} strokeWidth={2} />
        </View>
        <Text variant="title" style={{ marginTop: SPACE.lg, textAlign: 'center' }} accessibilityRole="header">
          This page doesn't exist
        </Text>
        <Text tone="muted" style={{ marginTop: SPACE.sm, textAlign: 'center', maxWidth: 300 }}>
          The link may be old. Head back home or start scanning.
        </Text>
      </View>
      <Button label="Go home" style={{ marginTop: SPACE.xxl }} onPress={() => router.replace('/')} />
      <Button label="Scan items" kind="secondary" size="md" style={{ marginTop: SPACE.md }} onPress={() => router.replace('/shop')} />
    </View>
  );
}
