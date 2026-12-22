Pod::Spec.new do |s|
 s.name = 'LumaPhotoBridge'
 s.version = '1.0.0'
 s.summary = 'Local photo library bridge'
 s.description = 'PhotoKit and paired transfers for Luma'
 s.author = 'Luma'
 s.homepage = 'https://localhost'
 s.license = { :type => 'Private' }
 s.platforms = { :ios => '16.4' }
 s.source = { :git => '' }
 s.static_framework = true
 s.dependency 'ExpoModulesCore'
 s.source_files = '**/*.swift'
 s.swift_version = '5.9'
 s.frameworks = 'Photos', 'PhotosUI', 'Security', 'CryptoKit'
end

