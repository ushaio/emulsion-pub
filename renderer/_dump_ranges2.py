import io
spec = {
 'DesktopWindowFrame.tsx': [(1, 40), (100, 195)],
 'Sidebar.tsx': [(1, 40)],
 'MoCloudQuotaWidget.tsx': [(1, 40), (40, 96), (152, 236)],
 'MoCloudNotificationWidget.tsx': [(1, 30), (200, 255)],
}
for f, ranges in spec.items():
    lines = io.open('src/components/layout/' + f, encoding='utf-8').read().split('\n')
    for a, b in ranges:
        print('=' * 8, f, a, b)
        for i in range(a - 1, min(b, len(lines))):
            print(f'{i+1}|{lines[i]}')
