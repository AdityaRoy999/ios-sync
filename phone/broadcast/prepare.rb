require 'xcodeproj'
require 'json'

config = JSON.parse(File.read('../app.json')).fetch('expo')
shared = %w[Connection Bulk SessionTicket].map { |name| "../modules/luma/ios/#{name}.swift" }
main = Xcodeproj::Project.open('Luma.xcodeproj')
target = main.targets.find { |t| t.name == 'Luma' }
(shared + ['../ClipboardIntents.swift']).each { |path| target.add_file_references([main.main_group.new_file(path)]) }
main.save

project = Xcodeproj::Project.new('Broadcast.xcodeproj')
ext = project.new_target(:app_extension, 'LumaBroadcast', :ios, '16.4')
(shared + ['../broadcast/SampleHandler.swift']).each { |path| ext.add_file_references([project.main_group.new_file(path)]) }
ext.build_configurations.each do |build|
  build.build_settings.merge!({
    'SWIFT_VERSION'=>'5.0', 'APPLICATION_EXTENSION_API_ONLY'=>'YES',
    'PRODUCT_BUNDLE_IDENTIFIER'=>config['ios']['bundleIdentifier'] + '.Broadcast',
    'INFOPLIST_FILE'=>'Broadcast.plist', 'TARGETED_DEVICE_FAMILY'=>'1,2',
    'CURRENT_PROJECT_VERSION'=>config['ios']['buildNumber'], 'MARKETING_VERSION'=>config['version']
  })
end
project.save
Xcodeproj::Plist.write_to_path({
  'CFBundleDisplayName'=>'Luma', 'CFBundleName'=>'LumaBroadcast', 'CFBundlePackageType'=>'XPC!',
  'CFBundleIdentifier'=>'$(PRODUCT_BUNDLE_IDENTIFIER)', 'CFBundleExecutable'=>'$(EXECUTABLE_NAME)',
  'CFBundleVersion'=>'$(CURRENT_PROJECT_VERSION)', 'CFBundleShortVersionString'=>'$(MARKETING_VERSION)',
  'NSLocalNetworkUsageDescription'=>'Share the screen with your paired Luma PC.',
  'NSExtension'=>{
    'NSExtensionPointIdentifier'=>'com.apple.broadcast-services-upload',
    'NSExtensionPrincipalClass'=>'$(PRODUCT_MODULE_NAME).SampleHandler',
    'RPBroadcastProcessMode'=>'RPBroadcastProcessModeSampleBuffer'
  }
}, 'Broadcast.plist')
Xcodeproj::Plist.write_to_path({'com.apple.security.application-groups'=>['group.com.lumapair.companion']},'Shared.entitlements')
