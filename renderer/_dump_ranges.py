import io, sys

spec = {
 'DesktopWindowFrame.tsx': [(195, 300), (330, 466)],
 'Sidebar.tsx': [(340, 380), (460, 517)],
 'AppCloseGuard.tsx': [(120, 207)],
 'CloudServiceSwitch.tsx': [(80, 198)],
 'MoCloudQuotaWidget.tsx': [(96, 152), (236, 338)],
 'MoCloudNotificationWidget.tsx': [(140, 200), (240, 313)],
}
for f, ranges in spec.items():
    lines = io.open('src/components/layout/' + f, encoding='utf-8').read().split('\n')
    for a, b in ranges:
        print('=' * 8, f, a, b)
        for i in range(a - 1, min(b, len(lines))):
            print(f'{i+1}|{lines[i]}')
